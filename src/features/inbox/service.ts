// Inbox logic: fans and messages (live and from sync), scoring, and the events OFMAPI pushes to the webhook.
import "server-only";
import { bus } from "../../lib/events.ts";
import { shrink } from "../../lib/image.ts";
import { singleton } from "../../lib/singleton.ts";
import { HttpError } from "../../lib/http.ts";
import { apiFor, pauseAuto, recordEvent, requirePermission, sendsAlone } from "../accounts/service.ts";
import { apiMessage } from "../../lib/integrations/ofmapi.ts";
import { claimPayments, deleteOldAlerts, claimPolls, claimRosters, claimRunningSyncs, getAccount, recordPaymentError, recordRosterError, recordSyncError, savePaymentProgress, startDuePayments, requestPoll, saveRosterProgress, saveSyncProgress, setAccountNote, startAccountSync, startDueRosters, startRoster, pauseImport, resumeImport, type Account } from "../accounts/queries.ts";
import { AI_NAME } from "../../config/ai.ts";
import { rateLimit } from "../auth/service.ts";
import { isPromoBio, isPromoChat, readMessage } from "./schema.ts";
import type { NotificationView } from "./types.ts";
import { parseSettings } from "../accounts/schema.ts";
import { isAutomaticMessage, accountsWithUnreadChats, deleteOldPresence, upsertPayments, hasAutoChats, markHistoryTried, nextUnreadChat, upsertRoster, addMessage, deleteAccountFans, deleteOldEvents, fanHistory, getFan, clearMediaPending, completeMessages, getStoredMedia, isCreatorChat, chatsToJudge, markCreators, savePromo, saveProfile, hasCompleteMessage, messagesWithMedia, markEventSeen, markPaid, recentMessages, saveScore, notificationRows, setChatMode, setFanHistory, setFanMode, setMessageMedia, upsertFan, type Fan, type StoredMedia } from "./queries.ts";

// ---- ingest: a fan's message and payments
export function htmlToText(html: string | null | undefined): string {
  return (html ?? "")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>\s*<p>/gi, "\n")
    .replace(/<[^>]+>/g, "")
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .trim();
}

export const isFanId = (v: unknown): v is string | number => (typeof v === "number" || typeof v === "string") && /^\d{1,20}$/.test(String(v));

/**
 * Store a message from a fan. Returns false if it was already stored.
 * triggerReply = false stores the message without waking the AI (used for old messages found by Sync).
 */
async function ingestFanMessage(
  account: Account,
  fan: { id: string; username?: string | null; name?: string | null },
  totalSpend: number | null,
  text: string,
  opts: { ofId?: string | null; createdAt?: number; triggerReply?: boolean; mediaPending?: boolean },
): Promise<boolean> {
  const f = await upsertFan(account.account_id, fan.id, { username: fan.username, name: fan.name, totalSpend });
  if (!(await addMessage(account.account_id, fan.id, "in", "fan", text, { ofId: opts.ofId, createdAt: opts.createdAt, mediaPending: opts.mediaPending }))) return false;

  const threshold = parseSettings(account.settings).humanSpendThreshold;
  if (f.mode === "assistant" && threshold != null && f.total_spend >= threshold) {
    await setFanMode(account.account_id, fan.id, "human", `existing spender ($${f.total_spend})`);
  }
  await rescore(account.account_id, fan.id);
  if (opts.triggerReply !== false) await bus.emit("fan:message", account.account_id, fan.id, {});
  return true;
}

/**
 * Store one message found in a chat's full history, either direction, without waking the AI or
 * changing fan mode. Used by a full sync to rebuild what was said. Live fan messages go through
 * ingestFanMessage; live creator replies sent directly in OnlyFans go through recordHumanReply.
 * Returns false if this OnlyFans message id was already stored (safe to call again on every sync).
 */
async function importHistoryMessage(
  account: Account,
  fan: { id: string; username?: string | null; name?: string | null },
  direction: "in" | "out",
  text: string,
  opts: { ofId?: string | null; createdAt?: number; media?: StoredMedia[]; price?: number; opened?: boolean },
): Promise<boolean> {
  await upsertFan(account.account_id, fan.id, { username: fan.username, name: fan.name });
  return addMessage(account.account_id, fan.id, direction, direction === "in" ? "fan" : "human", text, opts);
}

/** A tip or PPV purchase: the fan is paying, so a human takes over. */
async function recordPayment(account: Account, fanId: string, kind: "tip" | "PPV purchase", amount: number): Promise<void> {
  await markPaid(account.account_id, fanId);
  await afterPayment(account, fanId, kind === "tip" ? "tip" : "buy", `${kind} $${amount}`);
}
/** What a payment sets off: the line in the chat, who has the chat from now on, and the script or bump that answers it. */
export async function afterPayment(account: Account, fanId: string, what: "tip" | "buy", reason: string, line = `[${reason}]`, createdAt?: number): Promise<void> {
  const before = await getFan(account.account_id, fanId);
  await addMessage(account.account_id, fanId, "in", "system", line, { createdAt });
  const keep = { jazz: false };
  if (before?.mode === "assistant") await bus.emit("fan:paying", account.account_id, fanId, keep); // "Keep Jazz on after a payment"
  if (!keep.jazz) await setFanMode(account.account_id, fanId, "human", reason);
  await rescore(account.account_id, fanId);
  if (before?.mode === "assistant") await bus.emit("fan:paid", account.account_id, fanId, what); // the "Tipped" bump; a person who already had the chat thanks him
}


/** A person gives the chat back to Jazz. Auto-send chosen for this chat goes on as before, but only when that person may start it; else the replies wait as drafts. */
export async function handBack(userId: number, fan: Fan): Promise<void> {
  if (fan.mode === "human" && fan.ai_mode === "auto") await requirePermission(userId, "izzy.enable_auto").catch(() => setChatMode(fan.account_id, fan.fan_id, "draft"));
  await setFanMode(fan.account_id, fan.fan_id, "assistant", null);
}

/** Sent in OnlyFans, not by us: store it. A person's reply pauses the AI for this fan; the automatic welcome and a mass message do not. */
export async function recordHumanReply(accountId: string, fanId: string, msgId: string | null, text: string): Promise<void> {
  const automatic = await isAutomaticMessage(accountId, fanId, text);
  await addMessage(accountId, fanId, "out", "human", text, { ofId: msgId });
  if (automatic) return;
  await setFanMode(accountId, fanId, "human", "creator/team replied in OnlyFans");
}

// ---- scoring: how valuable a fan is
const INTENT_POINTS: Record<string, number> = { buying: 30, curious: 15, casual: 5, spam: 0, unknown: 5 };
const WEEK = 7 * 24 * 60 * 60 * 1000;

/**
 * 0-100: up to 50 for lifetime spend (log scale, $500+ = full), up to 30 for the latest
 * message intent, 20 if the fan paid in the last 7 days. Spam is always 0.
 */
export function scoreOf(fan: Pick<Fan, "total_spend" | "intent" | "last_paid_at">, now: number): { score: number; tier: "hot" | "warm" | "cold" } {
  const spend = 50 * Math.min(1, Math.log10(1 + fan.total_spend) / Math.log10(501));
  const intent = INTENT_POINTS[fan.intent] ?? 5;
  const recent = fan.last_paid_at && now - fan.last_paid_at < WEEK ? 20 : 0;
  const score = fan.intent === "spam" ? 0 : Math.round(spend + intent + recent);
  return { score, tier: score >= 60 ? "hot" : score >= 30 ? "warm" : "cold" };
}

export async function rescore(accountId: string, fanId: string, now = Date.now()): Promise<void> {
  const fan = await getFan(accountId, fanId);
  if (!fan) return;
  const { score, tier } = scoreOf(fan, now);
  await saveScore(accountId, fanId, score, tier);
}

// ---- sync: the first import runs in the background
// A new account starts an import of every chat with all its messages (accounts/queries.ts marks it 'running'). The worker (a loop locally,
// the cron on Vercel) calls runSyncSteps: each step reads inbox pages for up to STEP_BUDGET_MS and saves where it is (cursor and counters),
// so the import can stop and continue and no request has to wait for it. Inbox pages come newest first; the import ends at the last page.
// A conversation is read to its first message (about 3 messages per call, newest first); where it stopped is kept per fan (fans.history_cursor), so a
// long chat can span several steps, and a chat whose history is complete and whose latest message we store is skipped. One failed call skips that conversation, never the import.
const STEP_BUDGET_MS = 120_000;
const LEASE_MS = STEP_BUDGET_MS + 120_000; // a step holds the import this long; it ends well before
const SYNC_COOLDOWN_MS = 20_000;
const SYNC_AGAIN_MS = 30 * 60_000; // an import that finished starts again for unread chats after this
const FRESH_MS = 6 * 60 * 60 * 1000; // only a fresh, newly-seen last message wakes the AI
const MAX_CHATS = 50_000;
const MESSAGE_PAGES_PER_CHAT = 3; // the live poll reads only the newest pages of a changed chat
const PAGES_PER_VISIT = 100; // a chat is read this many pages (about 300 messages) at a time: short chats finish first, a long one goes on in the next round
// The first walk makes the account usable fast: a chat with a message in the last 30 days gets its newest FIRST_VISIT_PAGES pages, a quieter one is only listed.
// Everything else comes in the history rounds, where the payment ledger may already run beside it (claimPayments). A quiet fan who writes again: his newest messages are read when the chat is opened or before Jazz answers (refreshConversation).
const ACTIVE_MS = 30 * 24 * 60 * 60 * 1000;
const FIRST_VISIT_PAGES = 40;
const HISTORY_RETRY_MS = 10 * 60_000; // a chat that returned nothing is tried again after this
const HISTORY_PHASE = "history"; // sync_cursor once the inbox was walked: the chats still not read to their first message are read from our own list, smallest first
const HISTORY_MAX_PAGES = 1000; // a safety stop for one chat in the full import (about 3000 messages)
const RETRY_MS = 60_000;
const GIVE_UP_AFTER_MS = 6 * 60 * 60 * 1000;

function fanOf(chat: any): { id: string; username?: string | null; name?: string | null } | null {
  if (!isFanId(chat?.userId)) return null;
  return { id: String(chat.userId), username: chat.username ?? null, name: chat.name ? htmlToText(chat.name) : null }; // the API sends names HTML-escaped ("&amp;")
}

/** The photos, videos... of a message from the API. Only media the account can view gets a link; locked (paid) media is just labelled. */
function mediaOf(m: any): StoredMedia[] {
  return (Array.isArray(m?.media) ? m.media : []).map((x: any) => ({
    id: String(x.id),
    type: String(x.type ?? "media"),
    locked: !x.canView,
    price: Number(m.price) || 0,
    width: Number(x.width) > 0 ? Number(x.width) : null,
    height: Number(x.height) > 0 ? Number(x.height) : null,
    duration: Number(x.duration) > 0 ? Number(x.duration) : null,
    url: x.canView && typeof (x.downloadUrls?.full ?? x.downloadUrl) === "string" ? String(x.downloadUrls?.full ?? x.downloadUrl) : null,
  }));
}

function textOf(m: any): string {
  const t = htmlToText(m.text) || (m.mediaCount ? `[sent ${m.mediaCount} media]` : "[empty message]");
  return m.isTip ? `[tip] ${t}` : t;
}

/** "Sync now": run the import again from the newest chat (the worker does the work; this returns at once). */
export async function requestSync(account: Account): Promise<void> {
  await rateLimit(`sync:${account.account_id}`, 1, SYNC_COOLDOWN_MS, `Please wait ${SYNC_COOLDOWN_MS / 1000}s before syncing again.`);
  await startAccountSync(account.account_id);
  if (account.roster_status !== "done") await startRoster(account.account_id); // a roster that is read is refreshed once a day by the worker (startDueRosters), not by every press
}

// ---- the roster: every subscriber of the account (not only the ones who wrote)
// One request reads ROSTER_PAGES pages (10 fans each); a step is one request and the next one waits ROSTER_PACE_MS, so an account reads at most about
// 12 requests a minute, well under the provider's limit and leaving room for the chats. A roster of 18,000 fans takes about half an hour, 250,000 about seven hours.
const ROSTER_PAGES = 5;
const ROSTER_PACE_MS = 5_000;
const ROSTER_MAX = 1_000_000;
const rosterStamp = (v: unknown): number | null => (typeof v === "string" && Number.isFinite(Date.parse(v)) ? Date.parse(v) : null);

/** One round for the worker: starts the rosters that are due, then reads one request of every running roster nobody else is working on. `paceMs` is how long a roster rests between requests; `budgetMs` keeps reading for that long. */
export async function runRosterSteps(opts: { paceMs?: number; budgetMs?: number } = {}): Promise<void> {
  const paceMs = opts.paceMs ?? ROSTER_PACE_MS;
  const until = Date.now() + (opts.budgetMs ?? 0); // the cron calls once a minute: it keeps reading, one paced request after another, for this long
  await startDueRosters();
  do {
    const claimed = await claimRosters(LEASE_MS);
    for (const account of claimed) {
      try {
        await rosterStep(account, paceMs);
      } catch (err) {
        const giveUp = Date.now() - (account.roster_updated_at ?? Date.now()) > GIVE_UP_AFTER_MS && account.roster_count === 0;
        await recordRosterError(account.account_id, err instanceof Error ? err.message : String(err), giveUp ? null : RETRY_MS);
      }
    }
    if (!claimed.length || Date.now() + paceMs >= until) break;
    await new Promise((resolve) => setTimeout(resolve, paceMs));
  } while (Date.now() < until);
}

// ---- who is not a fan: another creator (OnlyFans says so on the account) or a promotion (most of what he writes)
/** Reads his profile once, then looks at what he wrote: call it before Jazz answers. A profile that cannot be read now is tried again at his next message. */
export async function checkSender(account: Account, fanId: string): Promise<void> {
  const fan = await getFan(account.account_id, fanId);
  if (fan && fan.profile_at == null) {
    const r = await (await apiFor(account.user_id)).users(account.account_id, [fanId]);
    const u = r.ok && Array.isArray(r.body?.users) ? r.body.users.find((x: any) => String(x?.id) === fanId) : null;
    if (u) await saveProfile(account.account_id, fanId, u.isPerformer === true || u.isVerified === true, isPromoBio(typeof u.about === "string" ? htmlToText(u.about) : ""));
  }
  await judgeSenders({ accountId: account.account_id, fanId });
}

const JUDGE_PER_RUN = 1000;
/** The promo rule on every chat with something new (or on one chat). */
export async function judgeSenders(only?: { accountId: string; fanId: string }): Promise<void> {
  const chats = await chatsToJudge(only ? 1 : JUDGE_PER_RUN, only);
  if (chats.length) await savePromo(chats.map((c) => ({ account_id: c.account_id, fan_id: c.fan_id, promo: isPromoChat(c.texts, c.own, c.bio_promo), seen: c.seen })));
}

// ---- the payment ledger: every tip and purchase of the account, whoever the fan is
// One request reads PAY_PAGES pages (10 payments each), newest first, and the next waits the pace. After the first full walk, a later walk stops at the first page it already knows.
const PAY_PAGES = 5;
const PAY_PACE_MS = 5_000;
const payStamp = (v: unknown): number | null => (typeof v === "string" && Number.isFinite(Date.parse(v)) ? Date.parse(v) : null);

/** One round for the worker: starts the ledgers that are due, then reads one request of every running ledger nobody else is working on (not while the chats are imported). */
export async function runPaymentSteps(opts: { paceMs?: number; budgetMs?: number } = {}): Promise<void> {
  const paceMs = opts.paceMs ?? PAY_PACE_MS;
  const until = Date.now() + (opts.budgetMs ?? 0);
  await startDuePayments();
  do {
    const claimed = await claimPayments(LEASE_MS);
    for (const account of claimed) {
      try {
        await paymentStep(account, paceMs);
      } catch (err) {
        const giveUp = (err instanceof HttpError && err.status === 403) || (Date.now() - (account.pay_updated_at ?? Date.now()) > GIVE_UP_AFTER_MS && account.pay_count === 0); // a 403 never gets better by waiting a minute
        await recordPaymentError(account.account_id, err instanceof Error ? err.message : String(err), giveUp ? null : RETRY_MS);
      }
    }
    if (!claimed.length || Date.now() + paceMs >= until) break;
    await new Promise((resolve) => setTimeout(resolve, paceMs));
  } while (Date.now() < until);
}

async function paymentStep(account: Account, paceMs: number): Promise<void> {
  const api = await apiFor(account.user_id, "import");
  const r = await api.transactions(account.account_id, account.pay_cursor ?? undefined, PAY_PAGES);
  if (!r.ok) throw new HttpError(r.status === 403 ? 403 : 502, `OFMAPI error: ${apiMessage(r)}`); // 403: the account is not a creator, so it has no ledger
  const list: any[] = Array.isArray(r.body?.transactions) ? r.body.transactions : [];
  const rows = list.flatMap((t) => {
    const at = payStamp(t?.createdAt);
    const amount = Number(t?.amount);
    if (!t?.id || !isFanId(t?.user?.id) || at == null || !Number.isFinite(amount)) return []; // a payment with no fan (or no date) is not ours to show
    return [{ id: String(t.id), fanId: String(t.user.id), type: typeof t.type === "string" ? t.type : "other", amount, net: Number.isFinite(Number(t.netAmount)) ? Number(t.netAmount) : null, fee: Number.isFinite(Number(t.fee)) ? Number(t.fee) : null, status: typeof t.status === "string" ? t.status : null, description: typeof t.description === "string" ? htmlToText(t.description).slice(0, 200) : null, createdAt: at }];
  });
  const changed = await upsertPayments(account.account_id, rows);
  const cursor = r.body?.cursor != null ? String(r.body.cursor) : null;
  const known = account.pay_full_at != null && list.length > 0 && changed === 0; // a page we already have, after a whole walk was done once: the older ones are stored too
  const finished = !list.length || !r.body?.hasMore || cursor == null || known;
  await savePaymentProgress(account.account_id, { cursor: finished ? null : cursor, added: changed, status: finished ? "done" : "running", paceMs });
}

async function rosterStep(account: Account, paceMs: number): Promise<void> {
  const api = await apiFor(account.user_id, "import");
  let total = account.roster_total;
  if (total == null) { // how many fans there are (OnlyFans' own "Fans" list): only for the progress, so a failure here does not matter
    const lists = await api.lists(account.account_id).catch(() => null);
    const size = lists?.ok && Array.isArray(lists.body?.lists) ? lists.body.lists.find((l: any) => l?.type === "fans")?.usersCount : null;
    total = typeof size === "number" ? size : null;
  }
  const r = await api.fansList(account.account_id, account.roster_cursor ?? undefined, ROSTER_PAGES);
  if (!r.ok) throw new HttpError(502, `OFMAPI error: ${apiMessage(r)}`);
  const fans: any[] = Array.isArray(r.body?.fans) ? r.body.fans : [];
  await upsertRoster(account.account_id, fans.filter((f) => isFanId(f?.id)).map((f) => ({ id: String(f.id), username: f.username ? String(f.username) : null, name: f.name ? htmlToText(String(f.name)) : null, avatar: typeof f.avatar === "string" ? f.avatar : null, subscribedAt: rosterStamp(f.subscribedAt), expiresAt: rosterStamp(f.subscriptionExpiresAt) })));
  await markCreators(account.account_id, fans.filter((f) => f?.isVerified === true).map((f) => String(f.id)));
  const count = account.roster_count + fans.length;
  const cursor = r.body?.cursor != null ? String(r.body.cursor) : null;
  const finished = !fans.length || !r.body?.hasMore || cursor == null || count >= ROSTER_MAX;
  await saveRosterProgress(account.account_id, { cursor, count, total, status: finished ? "done" : "running", paceMs });
}

/** The owner stops the background import of this account (it reads nothing from OnlyFans until resumed) or lets it go on, and forgets the strikes. */
export async function setImportPaused(account: Account, paused: boolean): Promise<void> {
  if (paused) await pauseImport(account.account_id);
  else {
    await resumeImport(account.account_id);
    if (account.sync_status === "failed") await startAccountSync(account.account_id); // a pause leaves the chat import "failed", and only a finished import starts again by itself
  }
}

// ---- handing a chat to a chatter
/** What a chatter needs to pick a chat up: the fan, what he spent, why a person had to take it (when Jazz or a tip sent it to a person) and his last words. */
export async function handoffSummary(accountId: string, fan: Fan): Promise<string> {
  const label = fan.nickname || fan.name || fan.username || fan.fan_id;
  const last = (await recentMessages(accountId, fan.fan_id, 12)).filter((m) => m.direction === "in" && m.text.trim()).at(-1);
  const why = fan.mode === "human" && fan.handoff_reason ? ` Why a person: ${fan.handoff_reason}.` : "";
  const spend = fan.total_spend > 0 ? ` Spent $${Math.round(fan.total_spend)}.` : "";
  const said = last ? ` Last from him: "${last.text.trim().slice(0, 140)}"` : "";
  return `${label}.${spend}${why}${said}`;
}

/** One round for the worker: continue every running import that nobody else is working on. */
export async function runSyncSteps(): Promise<void> {
  for (const { account_id } of await accountsWithUnreadChats(SYNC_AGAIN_MS)) await startAccountSync(account_id); // chats not read to their first message yet: no button to press
  for (const account of await claimRunningSyncs(LEASE_MS)) {
    try {
      await syncStep(account);
    } catch (err) {
      const giveUp = Date.now() - (account.sync_started_at ?? Date.now()) > GIVE_UP_AFTER_MS;
      await recordSyncError(account.account_id, err instanceof Error ? err.message : String(err), giveUp ? null : RETRY_MS);
    }
  }
}

async function syncStep(account: Account): Promise<void> {
  const api = await apiFor(account.user_id, "import");
  const startedAt = Date.now();
  let cursor = account.sync_cursor;
  let chats = account.sync_chats;
  let messages = account.sync_messages;
  if (cursor === HISTORY_PHASE) return historyRounds(api, account, startedAt, chats, messages);

  while (Date.now() - startedAt < STEP_BUDGET_MS) {
    const r = await api.inbox(account.account_id, cursor ?? undefined);
    if (!r.ok) throw new HttpError(502, `OFMAPI error: ${apiMessage(r)}`);
    const page: any[] = Array.isArray(r.body?.conversations) ? r.body.conversations : [];
    const pageCursor = cursor;
    const [chatsBefore, messagesBefore] = [chats, messages];
    for (const chat of page) {
      const fan = fanOf(chat);
      if (!fan) continue;
      const lastAt = Date.parse(chat.lastMessageTime ?? "");
      if (Number.isFinite(lastAt) && Date.now() - lastAt > ACTIVE_MS) {
        await upsertFan(account.account_id, fan.id, { username: fan.username, name: fan.name, avatarUrl: typeof chat.avatar === "string" ? chat.avatar : null });
        // read to the bottom before, yet its last message is not stored: the history rounds read it again
        if (chat.lastMessageId != null && (await fanHistory(account.account_id, fan.id))?.history_done && !(await hasCompleteMessage(account.account_id, String(chat.lastMessageId)))) await setFanHistory(account.account_id, fan.id, null, false);
        chats++;
        continue;
      }
      const read = await readConversation(api, account, fan, chat, { deadline: startedAt + STEP_BUDGET_MS, maxPages: FIRST_VISIT_PAGES });
      if (!read.finished) {
        // out of time in the middle of a long chat: the next step starts at this page again (finished chats are skipped, this one goes on where it stopped)
        await saveSyncProgress(account.account_id, { cursor: pageCursor, chats: chatsBefore, messages: messagesBefore + read.imported, oldPages: 0, status: "running" });
        return;
      }
      chats++;
      messages += read.imported;
    }
    cursor = r.body?.cursor != null ? String(r.body.cursor) : null;
    const finished = !page.length || !r.body?.hasMore || cursor == null || chats >= MAX_CHATS;
    if (finished) return historyRounds(api, account, startedAt, chats, messages); // the inbox is walked: now the chats that were only read in part
    await saveSyncProgress(account.account_id, { cursor, chats, messages, oldPages: 0, status: "running" });
  }
}

/** The second part of the import: chats not read to their first message, fewest stored messages first, each for PAGES_PER_VISIT pages at a time. Nothing is skipped; long chats come last. */
async function historyRounds(api: Awaited<ReturnType<typeof apiFor>>, account: Account, startedAt: number, chats: number, messages: number): Promise<void> {
  while (Date.now() - startedAt < STEP_BUDGET_MS) {
    const next = await nextUnreadChat(account.account_id, Date.now() - HISTORY_RETRY_MS);
    if (!next) {
      await saveSyncProgress(account.account_id, { cursor: null, chats, messages, oldPages: 0, status: "done" });
      return;
    }
    const read = await readConversation(api, account, { id: next.fan_id, username: next.username, name: next.name }, {}, { deadline: startedAt + STEP_BUDGET_MS, maxPages: PAGES_PER_VISIT });
    if (read.pages === 0 && read.finished) await markHistoryTried(account.account_id, next.fan_id); // nothing came back: try it again later, the others go on
    messages += read.imported;
    await saveSyncProgress(account.account_id, { cursor: HISTORY_PHASE, chats, messages, oldPages: 0, status: "running" });
  }
}

/**
 * Stores one conversation's messages (both directions). The live poll reads only the newest pages; the sync (`deadline` given) reads the whole chat down to its first
 * message, keeping where it stopped in fans.history_cursor. `finished` is false only when the deadline came first. `imported` = how many were new.
 */
async function readConversation(api: Awaited<ReturnType<typeof apiFor>>, account: Account, fan: { id: string; username?: string | null; name?: string | null }, chat: any, opts: { deadline?: number; maxPages?: number } = {}): Promise<{ imported: number; finished: boolean; pages: number }> {
  await upsertFan(account.account_id, fan.id, { username: fan.username, name: fan.name, avatarUrl: typeof chat.avatar === "string" ? chat.avatar : null });
  const full = opts.deadline != null;
  const history = full ? await fanHistory(account.account_id, fan.id) : null;
  const upToDate = chat.lastMessageId != null && (await hasCompleteMessage(account.account_id, String(chat.lastMessageId)));
  if (upToDate && (!full || history?.history_done)) return { imported: 0, finished: true, pages: 0 }; // already up to date

  let imported = 0;
  let finished = true;
  let pages = 0;
  const newIds = new Set<string>();
  let cursor: string | undefined = full && history?.history_cursor ? history.history_cursor : undefined;
  const caughtUpBefore = full && !!history?.history_done; // read to the first message once: only its newest messages are missing, not its whole past
  for (let p = 0; p < (full ? HISTORY_MAX_PAGES : MESSAGE_PAGES_PER_CHAT); p++) {
    if (full && Date.now() > opts.deadline!) { finished = false; break; }
    if (full && opts.maxPages != null && p >= opts.maxPages) break; // this visit is over: the cursor is saved, the chat goes on in a later round
    let r;
    try {
      r = await api.conversation(account.account_id, fan.id, cursor);
    } catch {
      break; // a timeout or network error: skip this conversation, the import goes on
    }
    if (r.status === 429) throw new HttpError(429, "OFMAPI asked to slow down"); // the step stops and is retried later
    if (!r.ok) break;
    const page: any[] = Array.isArray(r.body?.messages) ? r.body.messages : [];
    if (!page.length) {
      if (full) await setFanHistory(account.account_id, fan.id, null, true); // an answer with no messages: nothing more to read
      break;
    }
    pages++;
    let fresh = 0; // messages of this page we did not have
    for (const m of page) {
      const at = Date.parse(m.createdAt ?? "");
      const isNew = await importHistoryMessage(account, fan, m.isFromMe ? "out" : "in", textOf(m), { ofId: String(m.id), createdAt: at || undefined, media: mediaOf(m), price: Number(m.price) || 0, opened: !!m.isOpened });
      if (isNew) {
        imported++;
        fresh++;
        newIds.add(String(m.id));
      }
    }
    await clearMediaPending(account.account_id, page.map((m) => String(m.id)));
    if (caughtUpBefore && fresh === 0) { // a page with nothing new in a chat that was read to the bottom before: caught up, the older pages are stored already (it would cost a call a page, hundreds for a long chat)
      await setFanHistory(account.account_id, fan.id, null, true);
      break;
    }
    const last = !r.body?.hasMore || r.body?.cursor == null;
    cursor = last ? undefined : String(r.body.cursor);
    if (full) await setFanHistory(account.account_id, fan.id, cursor ?? null, last);
    if (last) break;
  }
  if (imported > 0) await rescore(account.account_id, fan.id);

  // The conversation list already told us the last message and whether it is unread; if that message turned out to be
  // new (not something an earlier import already stored), from the fan, and fresh, wake the AI.
  if (chat.lastMessageId != null && chat.lastMessageIsFromMe === false && newIds.has(String(chat.lastMessageId))) {
    const created = Date.parse(chat.lastMessageTime ?? "");
    const fresh = Number.isFinite(created) && Date.now() - created < FRESH_MS && (chat.unreadCount > 0 || chat.isRead === false);
    if (fresh) await bus.emit("fan:message", account.account_id, fan.id, {});
  }
  return { imported, finished, pages };
}

// ---- one chat on demand: its newest messages and fresh media links, read when someone needs that chat
// The provider's media links expire, and a sync only keeps the latest messages. So when a chat is opened, before the AI answers a fan, and when a
// media link stopped working, that one chat is read again (never more than once a minute per chat, shared by everyone asking at once).
// The normal read covers the newest pages. When a link of an OLDER message died, the read goes on page by page until that message is found
// (new messages push old ones down, so it may be deep); if the whole chat was read and the message is not in it, the sender removed it
// and its media is marked `gone` (so nobody asks again).
const REFRESH_COOLDOWN_MS = 60_000;
const FIND_MAX_PAGES = 150; // the provider's pages are small (about 3 messages): a chat of 400 messages is 130 pages
const GIVE_UP_FIND_MS = 60 * 60 * 1000; // a message we could not find is not searched for again for an hour
const WAIT_FOR_FIND_MS = 15_000; // a request waits this long for a search; it goes on in the background and the page asks again
const giveUps = () => singleton("find-give-ups", () => new Map<string, number>());
const refreshes = () => singleton("chat-refreshes", () => new Map<string, { at: number; running: Promise<number> | null }>());

/** Reads the chat again: stores messages we do not have, and replaces the media links with fresh ones. `find` is the OnlyFans id of an older message to look for. `skipped` means it was refreshed a moment ago.
 * `onlyNew` (before Jazz answers) stores just what is missing: saving 30 known messages again costs dozens of trips to the database.
 */
export async function refreshConversation(account: Account, fanId: string, opts: { find?: string; cooldownMs?: number; onlyNew?: boolean } = {}): Promise<{ imported: number; skipped: boolean }> {
  const key = `${account.account_id}:${fanId}:${opts.find ? "find" : opts.onlyNew ? "new" : "newest"}`;
  const state = refreshes().get(key);
  if (state?.running) return { imported: await state.running, skipped: false };
  if (state && Date.now() - state.at < (opts.cooldownMs ?? REFRESH_COOLDOWN_MS)) return { imported: 0, skipped: true };
  const entry: { at: number; running: Promise<number> | null } = { at: Date.now(), running: null };
  entry.running = (async () => {
    const fan = await getFan(account.account_id, fanId);
    if (!fan) return 0;
    const api = await apiFor(account.user_id);
    let imported = 0;
    let cursor: string | undefined;
    let found = false;
    let reachedEnd = false;
    const seen = new Set<string>();
    for (let p = 0; p < (opts.find ? FIND_MAX_PAGES : MESSAGE_PAGES_PER_CHAT); p++) {
      const r = await api.conversation(account.account_id, fanId, cursor);
      if (!r.ok) return imported; // a failed read proves nothing: do not mark anything as removed
      let page: any[] = Array.isArray(r.body?.messages) ? r.body.messages : [];
      if (opts.onlyNew && page.length) {
        const have = await completeMessages(account.account_id, page.map((m) => String(m.id)));
        page = page.filter((m) => !have.has(String(m.id)));
        if (!page.length) break; // caught up
      }
      for (const m of page) {
        seen.add(String(m.id));
        if (opts.find && String(m.id) === opts.find) found = true;
        const media = mediaOf(m);
        const at = Date.parse(m.createdAt ?? "");
        const isNew = await importHistoryMessage(account, { id: fanId, username: fan.username, name: fan.name }, m.isFromMe ? "out" : "in", textOf(m), { ofId: String(m.id), createdAt: at || undefined, media, price: Number(m.price) || 0, opened: !!m.isOpened });
        if (isNew) imported++;
        else if (media.length) await setMessageMedia(account.account_id, String(m.id), media); // the links we stored may be dead: replace them
      }
      await clearMediaPending(account.account_id, page.map((m) => String(m.id)));
      if (!page.length || !r.body?.hasMore || r.body?.cursor == null) {
        reachedEnd = true;
        break;
      }
      if (found) break;
      cursor = String(r.body.cursor);
    }
    if (imported > 0) await rescore(account.account_id, fanId);
    if (opts.find && !found) {
      if (reachedEnd) await markRemovedMedia(account.account_id, fanId, seen);
      else giveUps().set(`${account.account_id}:${opts.find}`, Date.now()); // read as far as allowed, not there: do not start the same long search again soon
    }
    return imported;
  })()
    .catch(() => 0) // a slow or failed read never breaks the page or the AI: they use what is stored
    .finally(() => {
      entry.running = null;
      entry.at = Date.now();
    });
  refreshes().set(key, entry);
  return { imported: await entry.running, skipped: false };
}

/** The whole chat was read and these stored messages with media are not in it: the sender removed them. */
async function markRemovedMedia(accountId: string, fanId: string, seen: Set<string>): Promise<void> {
  for (const m of await messagesWithMedia(accountId, fanId)) {
    if (m.of_id && !seen.has(m.of_id) && m.media.some((x) => !x.gone && !x.locked)) await setMessageMedia(accountId, m.of_id, m.media.map((x) => ({ ...x, gone: true, url: null })));
  }
}

// A chat with many pictures asks for all of them at once; too many connections to the provider at the same time make some of them time out.
const MAX_PARALLEL_DOWNLOADS = 4;
const gate = () => singleton("media-gate", () => ({ active: 0, waiting: [] as (() => void)[] }));
async function withDownloadSlot<T>(fn: () => Promise<T>): Promise<T> {
  const g = gate();
  if (g.active >= MAX_PARALLEL_DOWNLOADS) await new Promise<void>((resolve) => g.waiting.push(resolve));
  g.active++;
  try {
    return await fn();
  } finally {
    g.active--;
    g.waiting.shift()?.();
  }
}

const PHOTO_PX = 1000; // the widest box in a chat is under 500 px, twice that for sharp screens
const VIDEO_PART = 2 * 1024 * 1024;
/** The part of a video a browser asks for, 2 MB at most: it asks for "all of it" just to draw the first picture, and every byte passes through our server. It asks again while someone plays it. */
function videoPart(range: string | null | undefined): string | undefined {
  const m = /^bytes=(\d{1,12})-(\d{0,12})$/.exec(range ?? "");
  if (!m) return undefined;
  const from = Number(m[1]);
  return `bytes=${from}-${Math.min(m[2] ? Number(m[2]) : Infinity, from + VIDEO_PART - 1)}`;
}

/**
 * The file of one media of one message, ready to stream, or null. If the provider says the link is no longer valid, the
 * conversation is read again for fresh links and the download is tried once more.
 */
export function fetchMedia(account: Account, messageId: number, mediaId: string, range?: string | null): Promise<Response | null> {
  return withDownloadSlot(() => downloadMedia(account, messageId, mediaId, videoPart(range))).catch(() => null); // a network error is "not available" (the page retries), never a crash
}

async function downloadMedia(account: Account, messageId: number, mediaId: string, range?: string): Promise<Response | null> {
  const api = await apiFor(account.user_id);
  const find = async () => {
    const msg = await getStoredMedia(account.account_id, messageId);
    return { msg, item: msg?.media?.find((x) => x.id === mediaId) };
  };
  let { msg, item } = await find();
  if (!msg || !item?.url || item.locked || item.gone) return null; // not ours, unknown, paid and locked, or removed by the sender
  const foreign = msg.direction === "in" && (await isCreatorChat(account.account_id, msg.fan_id)); // another creator's content: only ever as a blurred picture
  if (foreign && item.type !== "photo") return null;
  if (foreign) range = undefined; // the blur needs the whole picture
  let res = await api.download(item.url, range);
  if (res && (res.status === 410 || res.status === 403 || res.status === 404)) {
    await res.arrayBuffer().catch(() => {});
    if (msg.of_id && Date.now() - (giveUps().get(`${account.account_id}:${msg.of_id}`) ?? 0) < GIVE_UP_FIND_MS) return null; // searched recently and not found
    const search = refreshConversation(account, msg.fan_id, msg.of_id ? { find: msg.of_id } : {});
    const done = await Promise.race([search.then(() => true), new Promise<boolean>((resolve) => setTimeout(() => resolve(false), WAIT_FOR_FIND_MS))]);
    if (!done) return null; // a long search is still running in the background: "not available yet", the page asks again
    item = (await find()).item;
    res = item?.url && !item.gone ? await api.download(item.url, range) : null;
  }
  if (!res || !res.ok) return null;
  return foreign ? blurred(res) : shrink(res, PHOTO_PX);
}

/** The picture shrunk to 16 pixels and drawn large again. The detail is gone before it leaves the server, so nothing in the browser can bring it back. */
async function blurred(res: Response): Promise<Response> {
  const { default: sharp } = await import("sharp");
  const tiny = await sharp(Buffer.from(await res.arrayBuffer())).rotate().resize(16, 16, { fit: "inside" }).png().toBuffer();
  const out = await sharp(tiny).resize(480, 480, { fit: "inside", kernel: "cubic" }).blur(14).flatten().jpeg({ quality: 70 }).toBuffer();
  return new Response(new Uint8Array(out), { headers: { "Content-Type": "image/jpeg" } });
}

// ---- live polling: new messages and their pictures without a button
// The webhook is the fast path but it only carries the words. Every POLL_EVERY_MS (or at once after a webhook about pictures) each connected account's
// newest inbox page is looked at: one call when nothing changed. A conversation whose latest message we do not store completely is read, so the message,
// its pictures and the AI's wake-up arrive within a minute even where no webhook can reach us.
const POLL_EVERY_MS = 60_000;
const POLL_MAX_PAGES = 5;

export async function runInboxPolls(): Promise<void> {
  for (const account of await claimPolls(POLL_EVERY_MS)) {
    try {
      await pollInbox(account);
    } catch (err) {
      console.error(`[poll] ${account.account_id}:`, err instanceof Error ? err.message : err);
    }
  }
}

async function pollInbox(account: Account): Promise<void> {
  const api = await apiFor(account.user_id);
  let cursor: string | undefined;
  for (let page = 0; page < POLL_MAX_PAGES; page++) {
    const r = await api.inbox(account.account_id, cursor);
    if (!r.ok) return;
    const chats: any[] = Array.isArray(r.body?.conversations) ? r.body.conversations : [];
    let changed = 0;
    for (const chat of chats) {
      const fan = fanOf(chat);
      if (!fan) continue;
      if (chat.lastMessageId != null && (await hasCompleteMessage(account.account_id, String(chat.lastMessageId)))) continue; // nothing new here
      changed++;
      await readConversation(api, account, fan, chat);
    }
    if (changed === 0 || !r.body?.hasMore || r.body?.cursor == null) return; // a page with nothing new: everything below it is older
    cursor = String(r.body.cursor);
  }
}

/** Subscribe to what the accounts feature announces: when a key is removed, the fans and messages of its accounts go too. */
export function startInbox(): void {
  const state = singleton("inbox-started", () => ({ started: false }));
  if (state.started) return;
  state.started = true;
  bus.on("connection:removed", (accountIds) => deleteAccountFans(accountIds));
}

// ---- webhook: events OFMAPI pushes to us
/** False if this event was already processed (OFMAPI delivers at least once). */
async function markSeen(userId: number, key: string | undefined, event: string): Promise<boolean> {
  if (!key) return true; // ephemeral events (e.g. typing) may carry no key
  return markEventSeen(userId, key, event);
}

/** The text of a webhook message (HTML), or a note when it is only media. */
function hookText(message: any): string {
  const text = htmlToText(message?.text) || (message?.media_count ? `[sent ${message.media_count} media]` : "[empty message]");
  return message?.is_tip ? `[tip] ${text}` : text;
}

/**
 * Handle one verified webhook for the user that owns this endpoint. Envelope: { event, event_id, account_id, payload }.
 * OFMAPI waits 10 seconds, so nothing slow happens here (AI and sending run in the worker).
 * shortcut: the payload field names come from OFMAPI's docs; a real messages.received delivery has not been captured yet. Check them against one.
 */
export async function handleWebhook(userId: number, body: any, idempotencyKey: string | undefined): Promise<void> {
  const event = body?.event;
  const accountId = body?.account_id;
  const p = body?.payload ?? {};
  if (typeof event !== "string" || typeof accountId !== "string") return;

  const account = await getAccount(accountId);
  if (!account || account.user_id !== userId) return; // tenant isolation: ignore other people's accounts
  // "Came online" is one event per visit of every fan: too many ids to store for 30 days, and a repeat does no harm (a fan is not bumped twice).
  if (event !== "users.online" && !(await markSeen(userId, idempotencyKey ?? body?.event_id, event))) return;

  const other = p.fan ?? p.user ?? p.message?.user;
  if (isFanId(other?.id) && (other.is_verified === true || other.is_performer === true)) await markCreators(accountId, [String(other.id)]);

  switch (event) {
    case "messages.received": {
      const msg = p.message ?? {};
      const from = msg.user ?? {};
      const fanId = p.from_user_id ?? from.id;
      if (!isFanId(fanId)) break;
      await ingestFanMessage(
        account,
        { id: String(fanId), username: from.username, name: from.name },
        null, // the webhook does not carry the fan's lifetime spend
        hookText(msg),
        { ofId: (msg.id ?? p.id) != null ? String(msg.id ?? p.id) : null, createdAt: Date.parse(msg.created_at ?? "") || undefined, mediaPending: Number(msg.media_count) > 0 },
      );
      if (Number(msg.media_count) > 0) await requestPoll(accountId); // the pictures are fetched by the next poll, now rather than in a minute
      break;
    }

    case "users.typing": {
      const fanId = p.user_id ?? p.fan?.id ?? p.from_user_id ?? p.id;
      if (isFanId(fanId)) await bus.emit("fan:typing", accountId, String(fanId));
      break;
    }

    case "messages.ppv.unlocked":
    case "tips.received": {
      const fan = p.fan ?? {};
      const fanId = fan.id ?? p.chat_id;
      if (!isFanId(fanId)) break;
      await upsertFan(accountId, String(fanId), { username: fan.username, name: fan.name });
      await recordPayment(account, String(fanId), event === "tips.received" ? "tip" : "PPV purchase", Number(p.amount) || 0);
      break;
    }

    case "messages.sent": {
      // Fires for every message sent from the account, including ours. For this event `message.user` is the fan it went to.
      // If it was not sent by this app, a person replied directly in OnlyFans: pause the AI for this fan.
      const msg = p.message ?? {};
      const toId = msg.user?.id;
      if (!isFanId(toId) || !(await getFan(accountId, String(toId)))) break;
      const msgId = (msg.id ?? p.id) != null ? String(msg.id ?? p.id) : null;
      await bus.emit("account:sent", accountId, String(toId), msgId, htmlToText(msg.text)); // the assistant tells us if it was not ours
      break;
    }

    case "accounts.session_expired":
      await setAccountNote(accountId, "OnlyFans reported: session expired. Reconnect this account in OFMAPI.");
      if (sendsAlone(account) || (await hasAutoChats(accountId))) await pauseAuto(accountId, "OnlyFans reported the session expired. Reconnect the account, then resume.", null);
      await recordEvent(account.user_id, null, "account.session_expired", "OnlyFans session expired: reconnect this account in OFMAPI", { accountId, severity: "critical" });
      break;

    case "posts.liked": {
      // shortcut: the payload fields are guessed from the other events (a real posts.liked delivery has not been captured); the payload is logged until one is.
      console.info("webhook posts.liked", JSON.stringify(p).slice(0, 1500));
      const who = p.fan ?? p.user ?? p.liked_by ?? {};
      const fanId = who.id ?? p.user_id ?? p.from_user_id;
      if (!isFanId(fanId)) break;
      // A fan we do not know yet joins the roster, not the inbox: a like is not a chat.
      if (!(await getFan(accountId, String(fanId)))) await upsertRoster(accountId, [{ id: String(fanId), username: who.username ?? null, name: who.name ?? null, avatar: null, subscribedAt: null, expiresAt: null }]);
      await bus.emit("fan:liked", accountId, String(fanId));
      break;
    }

    case "subscriptions.new":
    case "subscriptions.renewed": { // renewed = "a former subscriber subscribed again", not the monthly renewal
      // shortcut: OFMAPI's docs name `fan`, `price` and `is_trial`; no real delivery has been captured yet, so the payload is logged until one is.
      console.info(`webhook ${event}`, JSON.stringify(p).slice(0, 1500));
      const who = p.fan ?? p.user ?? {};
      const fanId = who.id ?? p.user_id;
      if (!isFanId(fanId)) break;
      await upsertRoster(accountId, [{ id: String(fanId), username: who.username ?? null, name: who.name ?? null, avatar: null, subscribedAt: Date.now(), expiresAt: null }]);
      await bus.emit("fan:subscribed", accountId, String(fanId), event === "subscriptions.renewed");
      break;
    }

    case "users.online": {
      // shortcut: the payload is not documented, so one per server process is logged until its fields are confirmed on a real delivery.
      const shape = singleton("online-payload", () => ({ logged: false }));
      if (!shape.logged) console.info("webhook users.online", JSON.stringify(p).slice(0, 1500));
      shape.logged = true;
      const fanId = p.fan?.id ?? p.user?.id ?? p.user_id ?? p.from_user_id ?? p.id;
      if (isFanId(fanId)) await bus.emit("fan:online", accountId, String(fanId));
      break;
    }

    case "posts.created":
    case "stories.created":
      // The payload is logged to learn its fields (nothing in it is used yet: only that she posted). shortcut: remove the log once they are known.
      console.info(`webhook ${event}`, JSON.stringify(p).slice(0, 1500));
      await bus.emit("account:posted", accountId, event === "posts.created" ? "post" : "story");
      break;

    default:
      break;
  }
}

// ---- retention: what we keep (ADR-0004)
const EVENT_KEEP_MS = 30 * 24 * 60 * 60 * 1000;

/** Nightly clean-up: webhook ids (only needed to ignore duplicate deliveries) after 30 days. Messages are kept (the whole history is imported). */
export async function purgeOldData(now = Date.now()): Promise<void> {
  await deleteOldEvents(now - EVENT_KEEP_MS);
  await deleteOldAlerts(now - 30 * 24 * 60 * 60 * 1000); // alerts about waiting chats are kept for a month
  await deleteOldPresence(now - 60 * 60 * 1000);
}

// ---- fan id from a URL
/** The fan named in the URL (`.../fans/[fanId]`): digits only, so it is safe to use as a key. */
export function requireFanId(raw: string | undefined): string {
  if (!isFanId(raw)) throw new HttpError(404, "Not found");
  return String(raw);
}

// ---- the bell: what happened in this account
const NEW_SUBSCRIBER_MS = 30 * 24 * 60 * 60 * 1000;

/** Sales and tips, new subscribers, and what happened to the chats (escalated, warned, Jazz switched off by someone), newest first. */
export async function notificationsOf(accountId: string, holderId: number | null = null): Promise<NotificationView[]> {
  const { paid, subs, events } = await notificationRows(accountId, holderId);
  const out: NotificationView[] = [];
  for (const p of paid) {
    const note = readMessage(p.text);
    if (p.direction === "out") out.push({ id: `m${p.id}`, kind: "sale", title: `$${Number(p.price).toFixed(0)} Sale`, line: `${p.who} paid $${Number(p.price).toFixed(2)}`, at: p.at, fanId: p.fan_id, name: p.who });
    else if (note.kind === "tip" && note.amount != null) out.push({ id: `m${p.id}`, kind: "tip", title: `$${note.amount.toFixed(0)} Tip`, line: `${p.who} paid $${note.amount.toFixed(2)}`, at: p.at, fanId: p.fan_id, name: p.who });
  }
  for (const s of subs) if (Date.now() - s.at < NEW_SUBSCRIBER_MS) out.push({ id: `s${s.fan_id}`, kind: "subscriber", title: "New subscriber", line: `${s.who} just subscribed`, at: s.at, fanId: s.fan_id, name: s.who });
  for (const e of events) {
    const reason = e.detail.slice(e.detail.indexOf(": ") + 2); // "<fan>: <reason>"
    const title = e.action === "fan.escalated" ? `${AI_NAME} escalated the chat with ${e.who}` : e.action === "fan.warned" ? `${AI_NAME} warned ${e.who} off a restricted topic - warning 1 of 1` : `${e.actor ?? "Someone"} ${e.detail}`;
    const line = e.action === "fan.escalated" || e.action === "fan.warned" ? reason.replace(/^Targeting: time waster.*/, "Fan is a time-waster").replace(/^Targeting: /, "") : "";
    out.push({ id: `e${e.id}`, kind: "escalation", title, line, at: e.at, fanId: e.fan_id, name: e.who });
  }
  return out.sort((a, b) => b.at - a.at).slice(0, 150);
}
