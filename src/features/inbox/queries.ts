import "server-only";
import { config } from "../../lib/config.ts";
import { db } from "../../lib/db.ts";
import { bus } from "../../lib/events.ts";
import type { FactView, FanFilter, InboxTab, FanView, FlowRunView, PaymentView } from "./types.ts";

/** What we keep for a media: the provider's link too. Those links stop working after a while (OnlyFans signs them), so they are refreshed when needed and never sent to the browser. */
export type StoredMedia = { id: string; type: string; locked: boolean; price: number; url: string | null; gone?: boolean; width?: number | null; height?: number | null; duration?: number | null };

export type Fan = FanView; // one shape for the database row and the API view

export type Message = {
  id: number;
  account_id: string;
  fan_id: string;
  direction: "in" | "out";
  source: string;
  text: string;
  of_id: string | null;
  created_at: number;
  media: StoredMedia[];
  /** What the fan was asked to pay for it (PPV), and whether he opened (bought) it. */
  price: number | null;
  opened: boolean;
};

export type RosterRow = { id: string; username: string | null; name: string | null; avatar: string | null; subscribedAt: number | null; expiresAt: number | null };
/** The fans of one roster request, put in or refreshed at once. A fan who is already known keeps spend, chat and score (and is still a chat fan); only name, picture and subscription dates are updated. A fan who is new here has no chat. */
export async function upsertRoster(accountId: string, rows: RosterRow[]): Promise<void> {
  if (!rows.length) return;
  await db.run(
    `INSERT INTO fans (account_id, fan_id, username, name, avatar_url, subscribed_at, expires_at)
     SELECT ?::text, * FROM unnest(?::text[], ?::text[], ?::text[], ?::text[], ?::bigint[], ?::bigint[])
     ON CONFLICT (account_id, fan_id) DO UPDATE SET
       username = COALESCE(excluded.username, fans.username),
       name = COALESCE(excluded.name, fans.name),
       avatar_url = COALESCE(excluded.avatar_url, fans.avatar_url),
       subscribed_at = COALESCE(excluded.subscribed_at, fans.subscribed_at),
       expires_at = excluded.expires_at`,
    [accountId, rows.map((r) => r.id), rows.map((r) => r.username), rows.map((r) => r.name), rows.map((r) => r.avatar), rows.map((r) => r.subscribedAt), rows.map((r) => r.expiresAt)],
  );
}
export const getFan = (accountId: string, fanId: string) =>
  db.one<Fan & { assigned_name: string | null; assigned_by_name: string | null }>(
    `SELECT fans.*, u.name AS assigned_name, ab.name AS assigned_by_name, ${SENDER} AS sender
     FROM fans
     LEFT JOIN users u ON u.id = fans.assigned_user_id
     LEFT JOIN users ab ON ab.id = fans.assigned_by_user_id
     WHERE fans.account_id = ? AND fans.fan_id = ?`,
    [accountId, fanId],
  );

export async function upsertFan(
  accountId: string,
  fanId: string,
  info: { username?: string | null; name?: string | null; totalSpend?: number | null; avatarUrl?: string | null },
): Promise<Fan> {
  await db.run(
    `INSERT INTO fans (account_id, fan_id, username, name, total_spend, avatar_url, has_chat) VALUES (?, ?, ?, ?, ?, ?, true)
     ON CONFLICT (account_id, fan_id) DO UPDATE SET
       has_chat = true,
       username = COALESCE(excluded.username, fans.username),
       name = COALESCE(excluded.name, fans.name),
       avatar_url = COALESCE(excluded.avatar_url, fans.avatar_url),
       total_spend = GREATEST(fans.total_spend, excluded.total_spend)`,
    [accountId, fanId, info.username ?? null, info.name ?? null, info.totalSpend ?? 0, info.avatarUrl ?? null],
  );
  return (await getFan(accountId, fanId))!;
}

/** Returns false if this OnlyFans message id was already stored. */
export async function addMessage(
  accountId: string,
  fanId: string,
  direction: "in" | "out",
  source: string,
  text: string,
  opts: { ofId?: string | null; createdAt?: number; media?: StoredMedia[]; mediaPending?: boolean; price?: number; opened?: boolean } = {},
): Promise<boolean> {
  const at = opts.createdAt ?? Date.now();
  const media = opts.media?.length ? JSON.stringify(opts.media) : null;
  const changed = await db.run(
    "INSERT INTO messages (account_id, fan_id, direction, source, text, of_id, created_at, media, media_pending, price, opened) VALUES (?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?, ?) ON CONFLICT DO NOTHING",
    [accountId, fanId, direction, source, text, opts.ofId ?? null, at, media, !!opts.mediaPending && !media, opts.price && opts.price > 0 ? opts.price : null, !!opts.opened],
  );
  if (changed === 0) {
    // Stored by an earlier sync, before media was kept: add the media now (never overwrite what is there).
    // Stored before the price and the opened flag were kept, or opened since: update them (a message that was opened stays opened).
    if (opts.ofId && (opts.opened || (opts.price ?? 0) > 0)) await db.run("UPDATE messages SET price = COALESCE(?, price), opened = opened OR ? WHERE account_id = ? AND of_id = ?", [opts.price && opts.price > 0 ? opts.price : null, !!opts.opened, accountId, opts.ofId]);
    if (media && opts.ofId) await db.run("UPDATE messages SET media = ?::jsonb, media_pending = false WHERE account_id = ? AND of_id = ? AND media IS NULL", [media, accountId, opts.ofId]);
    return false;
  }
  if (direction === "in") {
    await db.run("UPDATE fans SET last_message_at = GREATEST(COALESCE(last_message_at, 0), ?) WHERE account_id = ? AND fan_id = ?", [at, accountId, fanId]);
  }
  return true;
}

export async function recentMessages(accountId: string, fanId: string, limit = 30): Promise<Message[]> {
  const rows = await db.all<Omit<Message, "media"> & { media: StoredMedia[] | null }>("SELECT * FROM messages WHERE account_id = ? AND fan_id = ? ORDER BY created_at DESC, id DESC LIMIT ?", [accountId, fanId, limit]);
  return rows.reverse().map((m) => ({ ...m, media: m.media ?? [] }));
}

/** Written into a chat when the test code starts it over (`startOver`, assistant/service.ts). Only we write `system` messages, a fan cannot. */
export const CHAT_STARTS_OVER = "[Test code: for Jazz this chat starts over here]";
/** Written into a chat when a test code makes something up (`madeUp`, assistant/service.ts), */
export const MADE_UP_PURCHASE = "[Test code: a made-up purchase]";
export const MADE_UP_QUIET = "[Test code: 4 hours passed, the fan is online again]";
/** and what Jazz reads there instead. */
const AS_REAL: Record<string, string> = { [MADE_UP_PURCHASE]: "[PPV purchase]", [MADE_UP_QUIET]: "[hours later he comes online again]" };
/** What Jazz reads of a chat: `recentMessages`, but nothing from before it was started over, and what a test code made up looks real. */
export async function jazzMessages(accountId: string, fanId: string, limit = 30): Promise<Message[]> {
  const all = await recentMessages(accountId, fanId, limit);
  const codes = [config.testBuyCode, config.testQuietCode];
  return all
    .slice(all.findLastIndex((m) => m.source === "system" && m.text === CHAT_STARTS_OVER) + 1)
    .filter((m) => m.source !== "fan" || !codes.includes(m.text.trim().toLowerCase()))
    .map((m) => (m.source === "system" ? { ...m, text: AS_REAL[m.text] ?? m.text } : m));
}
/** When the chat was last started over (0 = never). */
export const startedOverAt = async (accountId: string, fanId: string): Promise<number> =>
  (await db.one<{ at: number | null }>("SELECT MAX(created_at) AS at FROM messages WHERE account_id = ? AND fan_id = ? AND source = 'system' AND text = ?", [accountId, fanId, CHAT_STARTS_OVER]))?.at ?? 0;

/** A message sent in OnlyFans that nobody wrote for this fan: he is not waiting for an answer, and it left within a minute of his subscribing (the automatic welcome) or 2 other fans got the same text in the last 30 days (a mass message). Ask before it is stored. */
export async function isAutomaticMessage(accountId: string, fanId: string, text: string, now = Date.now()): Promise<boolean> {
  if (text && (await db.one("SELECT 1 AS x FROM mass_sends WHERE account_id = ? AND btrim(text) = btrim(?) AND status IN ('sending', 'sent', 'scheduled', 'unknown') AND COALESCE(schedule_at, created_at) BETWEEN ? AND ? LIMIT 1", [accountId, text, now - 30 * 86_400_000, now + 60_000]))) return true; // our own mass message, also to one fan or to one who waits
  const last = await db.one<{ direction: string }>("SELECT direction FROM messages WHERE account_id = ? AND fan_id = ? AND source <> 'system' ORDER BY created_at DESC, id DESC LIMIT 1", [accountId, fanId]);
  if (last?.direction === "in") return false;
  if (await db.one("SELECT 1 AS x FROM fans WHERE account_id = ? AND fan_id = ? AND subscribed_at > ?", [accountId, fanId, now - 60_000])) return true;
  if (!text) return false;
  return (await db.all("SELECT DISTINCT fan_id FROM messages WHERE account_id = ? AND created_at > ? AND direction = 'out' AND source = 'human' AND text = ? AND fan_id <> ? LIMIT 2", [accountId, now - 30 * 86_400_000, text, fanId])).length === 2;
}

/** SQL: the fan `f` sent a priced message, which only creators can. A tip is left out, in case the provider puts its amount in `price`. */
const SENT_PRICED = "EXISTS (SELECT 1 FROM messages c WHERE c.account_id = f.account_id AND c.fan_id = f.fan_id AND c.direction = 'in' AND c.price > 0 AND c.source <> 'system' AND c.text NOT LIKE '[tip]%')";
const CREATOR_CHAT = `(f.is_creator OR ${SENT_PRICED})`;
/** SQL: the fan `f` is another creator or someone promoting, so Jazz leaves him alone (unless she is switched on for his chat). Whoever paid is a customer, whatever his account is. */
export const NOT_A_FAN = `(${SENT_PRICED} OR ((f.is_creator OR f.is_promo) AND COALESCE(f.total_spend, 0) <= 0))`;
/** SQL: what the chat list calls someone who is not a fan: 'creator' or 'promo', else NULL. */
const SENDER = `CASE WHEN NOT ${NOT_A_FAN} THEN NULL WHEN ${CREATOR_CHAT} THEN 'creator' ELSE 'promo' END`.replace(/\bf\./g, "fans."); // for a query on `fans`
export const isNotAFan = async (accountId: string, fanId: string): Promise<boolean> =>
  (await db.one(`SELECT 1 AS yes FROM fans f WHERE f.account_id = ? AND f.fan_id = ? AND ${NOT_A_FAN}`, [accountId, fanId])) != null;
/** OnlyFans says these accounts are creators. Never taken back. */
export const markCreators = (accountId: string, fanIds: string[]) =>
  db.run("UPDATE fans SET is_creator = true WHERE account_id = ? AND fan_id = ANY(?::text[]) AND NOT is_creator", [accountId, fanIds]);
export const saveProfile = (accountId: string, fanId: string, isCreator: boolean, bioPromo: boolean) =>
  db.run("UPDATE fans SET is_creator = is_creator OR ?, bio_promo = ?, profile_at = ? WHERE account_id = ? AND fan_id = ?", [isCreator, bioPromo, Date.now(), accountId, fanId]);

export type PromoCheck = { account_id: string; fan_id: string; own: string | null; bio_promo: boolean; seen: number; texts: string[] };
/** The chats with a message the promo rule has not seen yet (or just this one), each with his newest 30 texts. */
export const chatsToJudge = (limit: number, only?: { accountId: string; fanId: string }) =>
  db.all<PromoCheck>(
    `SELECT f.account_id, f.fan_id, a.username AS own, f.bio_promo, f.last_message_at AS seen,
            ARRAY(SELECT m.text FROM messages m WHERE m.account_id = f.account_id AND m.fan_id = f.fan_id AND m.source = 'fan' AND m.text <> '' ORDER BY m.created_at DESC, m.id DESC LIMIT 30) AS texts
     FROM fans f JOIN accounts a ON a.account_id = f.account_id
     WHERE f.last_message_at IS NOT NULL AND ${only ? "f.account_id = ? AND f.fan_id = ?" : "f.has_chat AND f.last_message_at > COALESCE(f.promo_at, 0)"} ORDER BY f.last_message_at DESC LIMIT ?`,
    only ? [only.accountId, only.fanId, limit] : [limit],
  );
export const savePromo = (rows: { account_id: string; fan_id: string; promo: boolean; seen: number }[]) =>
  db.run(
    `UPDATE fans SET is_promo = r.promo, promo_at = r.seen FROM unnest(?::text[], ?::text[], ?::boolean[], ?::bigint[]) AS r(account_id, fan_id, promo, seen)
     WHERE fans.account_id = r.account_id AND fans.fan_id = r.fan_id`,
    [rows.map((r) => r.account_id), rows.map((r) => r.fan_id), rows.map((r) => r.promo), rows.map((r) => r.seen)],
  );
/** The other side of this chat is a creator, not a fan. Their photos and videos are not ours to show. */
export const isCreatorChat = async (accountId: string, fanId: string): Promise<boolean> =>
  (await db.one(`SELECT 1 AS yes FROM fans f WHERE f.account_id = ? AND f.fan_id = ? AND ${CREATOR_CHAT}`, [accountId, fanId])) != null;

/** The media of one stored message (and whose conversation it is), only if the message belongs to this account. */
export const getStoredMedia = (accountId: string, messageId: number) =>
  db.one<{ fan_id: string; direction: string; of_id: string | null; media: StoredMedia[] | null }>("SELECT fan_id, direction, of_id, media FROM messages WHERE account_id = ? AND id = ?", [accountId, messageId]);

/** Who holds the chat a stored message belongs to (null: nobody, or no such message). */
export const holderOfMessage = async (accountId: string, messageId: number): Promise<number | null> =>
  (await db.one<{ assigned_user_id: number | null }>("SELECT f.assigned_user_id FROM messages m JOIN fans f ON f.account_id = m.account_id AND f.fan_id = m.fan_id WHERE m.account_id = ? AND m.id = ?", [accountId, messageId]))?.assigned_user_id ?? null;

/** The stored messages of one chat that have media (to tell which of them the provider no longer lists). */
export const messagesWithMedia = (accountId: string, fanId: string) =>
  db.all<{ of_id: string | null; media: StoredMedia[] }>("SELECT of_id, media FROM messages WHERE account_id = ? AND fan_id = ? AND of_id IS NOT NULL AND media IS NOT NULL", [accountId, fanId]);

/** Replaces a message's media with fresh links (the old ones stopped working). */
export async function setMessageMedia(accountId: string, ofId: string, media: StoredMedia[]): Promise<void> {
  await db.run("UPDATE messages SET media = ?::jsonb, media_pending = false WHERE account_id = ? AND of_id = ?", [JSON.stringify(media), accountId, ofId]);
}

/** Handing a fan to a human tells the assistant (via the bus) to stop its pending work for them. */
export async function setFanMode(accountId: string, fanId: string, mode: "assistant" | "human", reason: string | null): Promise<void> {
  await db.run("UPDATE fans SET mode = ?, handoff_reason = ? WHERE account_id = ? AND fan_id = ?", [mode, reason, accountId, fanId]);
  if (mode === "human") await bus.emit("fan:human", accountId, fanId);
}

export const setChatAi = (accountId: string, fanId: string, on: boolean) => db.run("UPDATE fans SET ai_on = ? WHERE account_id = ? AND fan_id = ?", [on, accountId, fanId]);
export const setChatMode = (accountId: string, fanId: string, mode: "draft" | "auto" | null) => db.run("UPDATE fans SET ai_mode = ? WHERE account_id = ? AND fan_id = ?", [mode, accountId, fanId]);
/** Whether Jazz answers any single chat of this account by itself, whatever the account's own mode. */
export const hasAutoChats = async (accountId: string) => !!(await db.one("SELECT 1 AS x FROM fans WHERE account_id = ? AND ai_mode = 'auto' AND mode = 'assistant' LIMIT 1", [accountId]));
export const clearChatAi = (accountId: string) => db.run("UPDATE fans SET ai_on = FALSE, ai_mode = NULL WHERE account_id = ? AND (ai_on OR ai_mode IS NOT NULL)", [accountId]);

export async function markPaid(accountId: string, fanId: string): Promise<void> {
  await db.run("UPDATE fans SET last_paid_at = ? WHERE account_id = ? AND fan_id = ?", [Date.now(), accountId, fanId]);
}

export async function saveAnalysis(accountId: string, fanId: string, intent: string, summary: string): Promise<void> {
  await db.run("UPDATE fans SET intent = ?, ai_summary = ? WHERE account_id = ? AND fan_id = ?", [intent, summary, accountId, fanId]);
}

export async function saveScore(accountId: string, fanId: string, score: number, tier: string): Promise<void> {
  await db.run("UPDATE fans SET score = ?, tier = ? WHERE account_id = ? AND fan_id = ?", [score, tier, accountId, fanId]);
}

/** False if this webhook delivery was already processed. */
export async function markEventSeen(userId: number, key: string, event: string): Promise<boolean> {
  const changed = await db.run("INSERT INTO events (user_id, idempotency_key, event, received_at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING", [userId, key, event, Date.now()]);
  return changed > 0;
}

/** How far the full-history import of a chat got: the provider's cursor for the next (older) page, and whether the oldest message was reached. */
export const fanHistory = (accountId: string, fanId: string) => db.one<{ history_cursor: string | null; history_done: boolean }>("SELECT history_cursor, history_done FROM fans WHERE account_id = ? AND fan_id = ?", [accountId, fanId]);
export const setFanHistory = (accountId: string, fanId: string, cursor: string | null, done: boolean) => db.run("UPDATE fans SET history_cursor = ?, history_done = ? WHERE account_id = ? AND fan_id = ?", [cursor, done, accountId, fanId]);
/** The next chat to read further: not read to its first message, fewest stored messages first (short chats finish first, a long one is read in slices), and not one that failed a moment ago. */
export const nextUnreadChat = (accountId: string, triedBefore: number) =>
  db.one<{ fan_id: string; username: string | null; name: string | null }>(
    `SELECT f.fan_id, f.username, f.name FROM fans f
     LEFT JOIN (SELECT fan_id, COUNT(*) AS n FROM messages WHERE account_id = ? GROUP BY fan_id) m ON m.fan_id = f.fan_id
     WHERE f.account_id = ? AND f.has_chat AND NOT f.history_done AND (f.history_tried_at IS NULL OR f.history_tried_at < ?)
     ORDER BY COALESCE(m.n, 0), f.fan_id LIMIT 1`,
    [accountId, accountId, triedBefore],
  );
export const markHistoryTried = (accountId: string, fanId: string) => db.run("UPDATE fans SET history_tried_at = ? WHERE account_id = ? AND fan_id = ?", [Date.now(), accountId, fanId]);

/** True if we already stored this OnlyFans message completely: a message whose pictures we were told about but have not fetched yet is not complete. */
export async function hasCompleteMessage(accountId: string, ofId: string): Promise<boolean> {
  return !!(await db.one("SELECT 1 FROM messages WHERE account_id = ? AND of_id = ? AND NOT media_pending", [accountId, ofId]));
}

/** Which of these messages are stored completely (nothing to add from the provider), in one query. */
export async function completeMessages(accountId: string, ofIds: string[]): Promise<Set<string>> {
  return new Set((await db.all<{ of_id: string }>("SELECT of_id FROM messages WHERE account_id = ? AND of_id = ANY(?) AND NOT media_pending", [accountId, ofIds])).map((r) => r.of_id));
}

/** These messages were read from the provider: whatever media they have is now stored, so nothing is pending for them. */
export async function clearMediaPending(accountId: string, ofIds: string[]): Promise<void> {
  if (ofIds.length) await db.run("UPDATE messages SET media_pending = false WHERE account_id = ? AND of_id = ANY(?) AND media_pending", [accountId, ofIds]);
}

/** Removes everything we stored about these accounts' fans (the key was removed). */
export async function deleteAccountFans(accountIds: string[]): Promise<void> {
  if (!accountIds.length) return;
  await db.run("DELETE FROM messages WHERE account_id = ANY(?)", [accountIds]);
  await db.run("DELETE FROM fans WHERE account_id = ANY(?)", [accountIds]);
}

export async function deleteOldEvents(before: number): Promise<void> {
  await db.run("DELETE FROM events WHERE received_at < ?", [before]);
}


const FAN_ORDER = {
  recent: "fans.last_message_at DESC NULLS LAST",
  oldest: "fans.last_message_at ASC NULLS LAST",
  spend: "fans.total_spend DESC, fans.last_message_at DESC NULLS LAST",
  least: "fans.total_spend ASC, fans.last_message_at DESC NULLS LAST",
  newest_fans: "fans.subscribed_at DESC NULLS LAST",
  oldest_fans: "fans.subscribed_at ASC NULLS LAST",
} as const;
export const FAN_SORTS = Object.keys(FAN_ORDER) as (keyof typeof FAN_ORDER)[];

/** SQL: the newest message of this chat is his, so it has no answer yet. */
const LAST_IS_HIS = "COALESCE((SELECT m.direction = 'in' FROM messages m WHERE m.account_id = fans.account_id AND m.fan_id = fans.fan_id ORDER BY m.created_at DESC, m.id DESC LIMIT 1), false)";
const HOT_SPEND = 200;
const HOT_MS = 24 * 60 * 60 * 1000;
const COOLING_MS = 7 * 24 * 60 * 60 * 1000;
export const INBOX_TABS = ["reply", "escalated", "hot", "cooling"] as const satisfies readonly InboxTab[];

/**
 * What puts a chat in a tab. Cooling, as seen in SuperCreator: 7 days without a message from either side, where a mass message (the same text to 3 or more fans) does not count.
 * A chat that only began in those 7 days (a new fan with just the welcome text) is not cooling. Hot is our own guess of their rule.
 */
function tabWhere(tab: InboxTab, accountId: string): { sql: string; params: unknown[] } {
  if (tab === "reply") return { sql: `(fans.last_message_at IS NOT NULL AND ${LAST_IS_HIS})`, params: [] }; // most chats never had a message of his: do not look those up
  if (tab === "escalated") return { sql: "fans.mode = 'human'", params: [] };
  if (tab === "hot") return { sql: "(fans.total_spend >= ? AND fans.last_message_at >= ?)", params: [HOT_SPEND, Date.now() - HOT_MS] };
  const since = Date.now() - COOLING_MS;
  return {
    sql: `((fans.last_message_at < ? OR EXISTS (SELECT 1 FROM messages m WHERE m.account_id = fans.account_id AND m.fan_id = fans.fan_id AND m.created_at < ?))
      AND fans.fan_id NOT IN (SELECT m.fan_id FROM messages m WHERE m.account_id = ? AND m.created_at >= ? AND NOT (m.direction = 'out' AND m.source = 'human' AND m.text IN
        (SELECT text FROM messages WHERE account_id = ? AND created_at >= ? AND direction = 'out' AND source = 'human' AND text <> '' GROUP BY text HAVING COUNT(DISTINCT fan_id) >= 3))))`,
    params: [since, since, accountId, since, accountId, since],
  };
}

/** Whether this chat is in the Cooling tab. */
export async function isCooling(accountId: string, fanId: string): Promise<boolean> {
  const t = tabWhere("cooling", accountId);
  return (await db.one(`SELECT 1 AS yes FROM fans WHERE account_id = ? AND fan_id = ? AND ${t.sql}`, [accountId, fanId, ...t.params])) != null;
}

/** The chats of one account that match the filters (the tab is left to the caller). */
function fanWhere(accountId: string, f: FanFilter): { where: string[]; params: unknown[] } {
  const where = ["fans.account_id = ?", "fans.has_chat"]; // the roster (subscribers with no chat) is not the inbox
  const params: unknown[] = [accountId];
  const q = (f.q ?? "").trim().toLowerCase().slice(0, 60);
  if (q) { where.push("(LOWER(COALESCE(fans.username, '')) LIKE ? OR LOWER(COALESCE(fans.name, '')) LIKE ? OR LOWER(COALESCE(fans.nickname, '')) LIKE ?)"); params.push(`%${q}%`, `%${q}%`, `%${q}%`); } // the search runs over every chat, not only the 500 that fit on the list
  if (f.tier && ["hot", "warm", "cold"].includes(f.tier)) { where.push("fans.tier = ?"); params.push(f.tier); }
  if (f.min != null) { where.push("fans.total_spend >= ?"); params.push(f.min); }
  if (f.max != null) { where.push("fans.total_spend <= ?"); params.push(f.max); }
  if (f.within != null) { where.push("fans.subscribed_at >= ?"); params.push(Date.now() - f.within * 24 * 60 * 60 * 1000); } // a fan whose subscribe date is not read yet does not match
  if (f.hideAi) where.push("fans.mode = 'human'"); // what Jazz handles is hidden: only the chats a person owns stay
  if (f.hideCreators) where.push(`NOT ${NOT_A_FAN.replace(/\bf\./g, "fans.")}`);
  if (f.only) { where.push("fans.fan_id = ANY(?::text[])"); params.push(f.only); }
  if (f.assigned === "unassigned") where.push("fans.assigned_user_id IS NULL");
  if (f.assigned === "me" && f.assignedTo) { where.push("fans.assigned_user_id = ?"); params.push(f.assignedTo); }
  if (f.assigned === "any") where.push("fans.assigned_user_id IS NOT NULL");
  if (f.assignedTo && f.assigned !== "me") { where.push("fans.assigned_user_id = ?"); params.push(f.assignedTo); }
  return { where, params };
}

/** How many chats each tab holds under the same filters: counted in the database, not from the 500 on the list. */
export async function tabCounts(accountId: string, f: FanFilter = {}): Promise<Record<InboxTab, number>> {
  const { where, params } = fanWhere(accountId, f);
  const tabs = INBOX_TABS.map((t) => tabWhere(t, accountId));
  const row = await db.one<Record<InboxTab, number>>(
    `SELECT ${INBOX_TABS.map((t, i) => `COUNT(*) FILTER (WHERE ${tabs[i]!.sql}) AS ${t}`).join(", ")} FROM fans WHERE ${where.join(" AND ")}`,
    [...tabs.flatMap((t) => t.params), ...params],
  );
  return row!;
}

/** The fans of one account, newest chat first unless `sort` says otherwise. `unread` = his newest message has no answer yet. */
export function listFans(accountId: string, f: FanFilter = {}): Promise<(Fan & { unread: boolean; assigned_name: string | null })[]> {
  const { where, params } = fanWhere(accountId, f);
  if (f.tab) { const t = tabWhere(f.tab, accountId); where.push(t.sql); params.push(...t.params); }
  return db.all<Fan & { unread: boolean; assigned_name: string | null }>(
    `SELECT fans.*, u.name AS assigned_name,
            ${LAST_IS_HIS} AS unread,
            ${SENDER} AS sender,
            (SELECT left(m.text, 160) FROM messages m WHERE m.account_id = fans.account_id AND m.fan_id = fans.fan_id ORDER BY m.created_at DESC, m.id DESC LIMIT 1) AS last_text
     FROM fans LEFT JOIN users u ON u.id = fans.assigned_user_id WHERE ${where.join(" AND ")} ORDER BY ${f.unreadFirst ? "unread DESC, " : ""}${FAN_ORDER[f.sort ?? "recent"]} LIMIT 500`,
    params,
  );
}

/** Only a fan of this account. An empty nickname removes it. */
export const setNickname = (accountId: string, fanId: string, nickname: string) =>
  db.run("UPDATE fans SET nickname = ? WHERE account_id = ? AND fan_id = ?", [nickname.trim().slice(0, 40) || null, accountId, fanId]);

export const setLanguage = (accountId: string, fanId: string, language: string | null) =>
  db.run("UPDATE fans SET language = ? WHERE account_id = ? AND fan_id = ?", [language?.trim().slice(0, 40) || null, accountId, fanId]);

/** The raw events of an account the bell lists: paid-for PPVs and tips (messages), new subscribers and the chats a person took over. */
export async function notificationRows(accountId: string, holderId: number | null) {
  const name = "COALESCE(f.nickname, f.name, f.username, f.fan_id)";
  const mine = holderId === null ? "" : " AND f.assigned_user_id = ?"; // a chatter hears only about the chats they hold
  const args = holderId === null ? [accountId] : [accountId, holderId];
  const [paid, subs, events] = await Promise.all([
    db.all<{ id: number; fan_id: string; who: string; price: number | null; text: string; at: number; direction: string }>(
      `SELECT m.id, m.fan_id, ${name} AS who, m.price, m.text, m.created_at AS at, m.direction FROM messages m JOIN fans f ON f.account_id = m.account_id AND f.fan_id = m.fan_id
       WHERE m.account_id = ?${mine} AND ((m.direction = 'out' AND m.opened AND m.price > 0) OR m.text LIKE '[tip]%') ORDER BY m.created_at DESC LIMIT 100`, args),
    db.all<{ fan_id: string; who: string; at: number }>(`SELECT f.fan_id, ${name} AS who, f.subscribed_at AS at FROM fans f WHERE f.account_id = ?${mine} AND f.subscribed_at IS NOT NULL ORDER BY f.subscribed_at DESC LIMIT 50`, args),
    // what happened to the chats, from the activity log: handed over, warned, or Jazz switched off or on by someone. Another creator's promotion is not news.
    db.all<{ id: number; fan_id: string; who: string; action: string; detail: string; actor: string | null; at: number }>(
      `SELECT a.id, a.fan_id, ${name} AS who, a.action, a.detail, COALESCE(NULLIF(t.display_name, ''), u.name, u.email) AS actor, a.created_at AS at
       FROM team_activity a JOIN fans f ON f.account_id = a.account_id AND f.fan_id = a.fan_id LEFT JOIN users u ON u.id = a.actor_id LEFT JOIN team_members t ON t.user_id = a.actor_id AND t.owner_id = a.owner_id
       WHERE a.account_id = ?${mine} AND a.action IN ('fan.escalated', 'fan.warned', 'jazz.off', 'jazz.on', 'chat.taken_over') AND (a.actor_id IS NOT NULL OR NOT ${NOT_A_FAN}) ORDER BY a.created_at DESC, a.id DESC LIMIT 100`, args),
  ]);
  return { paid, subs, events };
}
export const setReminder = (accountId: string, fanId: string, at: number | null) =>
  db.run("UPDATE fans SET remind_at = ? WHERE account_id = ? AND fan_id = ?", [at, accountId, fanId]);

/** Assign (or unassign) a chat to a team member. The assignee must be a user id; null clears it. */
export const setAssigned = async (accountId: string, fanId: string, userId: number | null, byUserId: number | null = null) => {
  const now = Date.now();
  // Log the change first (only when the holder really changes), reading who held it from the fan row.
  await db.run(
    "INSERT INTO assignment_events (account_id, fan_id, from_user_id, to_user_id, by_user_id, at) SELECT account_id, fan_id, assigned_user_id, ?::integer, ?::integer, ?::bigint FROM fans WHERE account_id = ? AND fan_id = ? AND assigned_user_id IS DISTINCT FROM ?::integer",
    [userId, byUserId, now, accountId, fanId, userId],
  );
  await db.run("UPDATE fans SET assigned_user_id = ?, assigned_by_user_id = ?, assigned_at = ? WHERE account_id = ? AND fan_id = ?", [userId, userId ? byUserId : null, userId ? now : null, accountId, fanId]);
};

/** Who held this chat before, newest first (names, not ids). */
export const assignmentHistory = (accountId: string, fanId: string) =>
  db.all<{ id: number; at: number; from_name: string | null; to_name: string | null; by_name: string | null }>(
    `SELECT e.id, e.at, COALESCE(f.name, f.email) AS from_name, COALESCE(t.name, t.email) AS to_name, COALESCE(b.name, b.email) AS by_name
     FROM assignment_events e
     LEFT JOIN users f ON f.id = e.from_user_id LEFT JOIN users t ON t.id = e.to_user_id LEFT JOIN users b ON b.id = e.by_user_id
     WHERE e.account_id = ? AND e.fan_id = ? ORDER BY e.at DESC, e.id DESC LIMIT 20`,
    [accountId, fanId],
  );

/** Fan ids in this account that belong to a creator fan list (by creator_list_members). */
export async function fanIdsInList(accountId: string, listId: number, onlyUnassigned = false): Promise<string[]> {
  const rows = await db.all<{ fan_id: string }>(
    `SELECT f.fan_id FROM fans f JOIN creator_list_members m ON m.fan_id = f.fan_id JOIN creator_items i ON i.id = m.list_id WHERE f.account_id = ? AND i.account_id = ? AND m.list_id = ?${onlyUnassigned ? " AND f.assigned_user_id IS NULL" : ""}`,
    [accountId, accountId, listId],
  );
  return rows.map((r) => r.fan_id);
}

export async function fanCounts(accountId: string): Promise<{ total: number; read: number; fans: number; spendRead: number; human: number; hot: number; autoChats: number }> {
  const row = await db.one<{ total: number; read: number; fans: number; spendRead: number; human: number; hot: number; autoChats: number }>(
    `SELECT COUNT(*) FILTER (WHERE has_chat) AS total,
            COUNT(*) FILTER (WHERE has_chat AND history_done) AS read,
            COUNT(*) AS fans,
            COUNT(*) FILTER (WHERE stats_at IS NOT NULL) AS "spendRead",
            COUNT(*) FILTER (WHERE mode = 'human') AS human,
            COUNT(*) FILTER (WHERE tier = 'hot') AS hot,
            COUNT(*) FILTER (WHERE ai_mode = 'auto' AND mode = 'assistant') AS "autoChats"
     FROM fans WHERE account_id = ?`,
    [accountId],
  );
  return row!;
}

/** Accounts whose import is over but which still have chats not read to their first message (a new chat, or an older import): they are started again, at most once in `idleMs`. */
export const accountsWithUnreadChats = (idleMs: number, now = Date.now()) =>
  db.all<{ account_id: string }>(
    `SELECT a.account_id FROM accounts a WHERE a.sync_status = 'done' AND a.sync_updated_at < ? AND EXISTS (SELECT 1 FROM fans f WHERE f.account_id = a.account_id AND f.has_chat AND NOT f.history_done)`,
    [now - idleMs],
  );

/** The media ids this fan has already paid for in his chat. */
export const boughtMedia = async (accountId: string, fanId: string) =>
  new Set((await db.all<{ id: string }>("SELECT DISTINCT e->>'id' AS id FROM messages m, jsonb_array_elements(CASE WHEN jsonb_typeof(m.media) = 'array' THEN m.media ELSE '[]'::jsonb END) e WHERE m.account_id = ? AND m.fan_id = ? AND m.direction = 'out' AND m.price > 0 AND m.opened", [accountId, fanId])).map((r) => r.id));

/** Messages the creator side sent with a priced (locked) attachment, newest first, the same text and price counted once. */
export async function recentPpvs(accountId: string, limit = 100): Promise<{ text: string; price: number; media: StoredMedia[]; sentAt: number }[]> {
  const rows = await db.all<{ text: string; media: StoredMedia[]; created_at: number }>(
    "SELECT text, media, created_at FROM messages WHERE account_id = ? AND direction = 'out' AND jsonb_typeof(media) = 'array' AND EXISTS (SELECT 1 FROM jsonb_array_elements(media) e WHERE COALESCE((e->>'price')::numeric, 0) > 0) ORDER BY created_at DESC LIMIT 1000",
    [accountId],
  );
  const seen = new Set<string>();
  const out = [];
  for (const r of rows) {
    const price = Math.max(...r.media.map((m) => Number(m.price) || 0));
    const key = `${r.text}|${price}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ text: r.text, price, media: r.media, sentAt: r.created_at });
    if (out.length >= limit) break;
  }
  return out;
}

/** Messages we sent that went to several fans: `best` = priced ones (PPVs), `mass` = any text. Ranked by how many fans got it; the sales are not known, only the reach. */
export async function widelySent(accountId: string, kind: "best" | "mass", limit = 100): Promise<{ text: string; price: number; media: StoredMedia[]; sentAt: number; fans: number }[]> {
  const priced = "EXISTS (SELECT 1 FROM jsonb_array_elements(media) e WHERE COALESCE((e->>'price')::numeric, 0) > 0)";
  const rows = await db.all<{ text: string; media: StoredMedia[]; last_at: number; fans: number }>(
    `SELECT text, (array_agg(media ORDER BY created_at DESC))[1] AS media, MAX(created_at) AS last_at, COUNT(DISTINCT fan_id) AS fans FROM messages WHERE account_id = ? AND direction = 'out' AND source <> 'system' AND text <> '' AND ${kind === "best" ? `jsonb_typeof(media) = 'array' AND ${priced}` : "TRUE"} GROUP BY text HAVING COUNT(DISTINCT fan_id) >= 3 ORDER BY fans DESC, last_at DESC LIMIT ?`,
    [accountId, limit],
  );
  return rows.map((r) => ({ text: r.text, price: Array.isArray(r.media) ? Math.max(0, ...r.media.map((m) => Number(m.price) || 0)) : 0, media: Array.isArray(r.media) ? r.media : [], sentAt: r.last_at, fans: r.fans }));
}

/** How long her real texts are: the median word count of the replies a person sent to single fans (mass messages, the same text to 3+ fans, are left out). Null when there are too few. */
export async function herTypicalWords(accountId: string): Promise<number | null> {
  const rows = await db.all<{ text: string }>(
    "SELECT text FROM messages WHERE account_id = ? AND direction = 'out' AND source = 'human' AND text <> '' AND text NOT IN (SELECT text FROM messages WHERE account_id = ? AND direction = 'out' GROUP BY text HAVING COUNT(DISTINCT fan_id) >= 3) ORDER BY created_at DESC LIMIT 300",
    [accountId, accountId],
  );
  if (rows.length < 15) return null;
  const n = rows.map((r) => r.text.trim().split(/\s+/).length).sort((a, b) => a - b);
  return n[Math.floor(n.length / 2)]!;
}

/** How high a fan ranks among this account's paying fans: 4 = he is in the top 4%. Null if he has not spent. Only fans whose spend is known count, so it firms up as the spend is read. */
export async function spendTopPercent(accountId: string, spend: number): Promise<number | null> {
  if (!(spend > 0)) return null;
  const r = await db.one<{ above: number; paying: number }>("SELECT COUNT(*) FILTER (WHERE total_spend > ?) AS above, COUNT(*) AS paying FROM fans WHERE account_id = ? AND total_spend > 0", [spend, accountId]);
  return r && r.paying ? Math.max(1, Math.ceil(((r.above + 1) / r.paying) * 100)) : null;
}

/** The meaning of `total_spend` that is stored now (see migration 018). Raise it when the meaning changes: every fan is then read once more. */
export const SPEND_VERSION = 2;

/** Spend and subscribe date as the provider reports them (`stats_at` says how fresh they are). */
export const setFanStats = (accountId: string, fanId: string, totalSpend: number | null, subscribedAt: number | null) =>
  db.run("UPDATE fans SET total_spend = COALESCE(?, total_spend), subscribed_at = COALESCE(?, subscribed_at), stats_at = ?, stats_v = ? WHERE account_id = ? AND fan_id = ?", [totalSpend, subscribedAt, Date.now(), SPEND_VERSION, accountId, fanId]);

// ---- what is known about a fan (migration 019)
export const factsOf = (accountId: string, fanId: string) =>
  db.all<FactView>("SELECT id, kind, label, text, source, created_at FROM fan_facts WHERE account_id = ? AND fan_id = ? ORDER BY id", [accountId, fanId]);

// ---- the payment ledger (migration 031)
export type PaymentRow = { id: string; fanId: string; type: string; amount: number; net: number | null; fee: number | null; status: string | null; description: string | null; createdAt: number };
/** Stores a page of the ledger; says how many rows were new or changed (a pending payment turning done counts), so a page of 0 is a page already known. */
export async function upsertPayments(accountId: string, rows: PaymentRow[]): Promise<number> {
  const unique = [...new Map(rows.map((r) => [r.id, r])).values()];
  if (!unique.length) return 0;
  const changed = await db.all<{ tx_id: string }>(
    `INSERT INTO fan_payments (account_id, tx_id, fan_id, type, amount, net, fee, status, description, created_at)
     SELECT ?::text, * FROM unnest(?::text[], ?::text[], ?::text[], ?::numeric[], ?::numeric[], ?::numeric[], ?::text[], ?::text[], ?::bigint[])
     ON CONFLICT (account_id, tx_id) DO UPDATE SET status = excluded.status, amount = excluded.amount, net = excluded.net, fee = excluded.fee
       WHERE fan_payments.status IS DISTINCT FROM excluded.status OR fan_payments.amount IS DISTINCT FROM excluded.amount
     RETURNING tx_id`,
    [accountId, unique.map((r) => r.id), unique.map((r) => r.fanId), unique.map((r) => r.type), unique.map((r) => r.amount), unique.map((r) => r.net), unique.map((r) => r.fee), unique.map((r) => r.status), unique.map((r) => r.description), unique.map((r) => r.createdAt)],
  );
  return changed.length;
}
/** How many messages the creator side wrote in this chat. */
export const outgoingCount = async (accountId: string, fanId: string) => Number((await db.one<{ n: number }>("SELECT COUNT(*) AS n FROM messages WHERE account_id = ? AND fan_id = ? AND direction = 'out'", [accountId, fanId]))?.n ?? 0);
/** Whether the whole ledger of the account was read once (its totals can be trusted). */
export const ledgerRead = async (accountId: string) => !!(await db.one<{ pay_full_at: number | null }>("SELECT pay_full_at FROM accounts WHERE account_id = ?", [accountId]))?.pay_full_at;
/** A fan's payments, newest first. */
export const paymentsOfFan = (accountId: string, fanId: string) =>
  db.all<PaymentView>("SELECT tx_id AS id, type, amount, status, created_at, description FROM fan_payments WHERE account_id = ? AND fan_id = ? ORDER BY created_at DESC LIMIT 500", [accountId, fanId]);
/** What each of these fans paid in tips (one query for a page of a table). */
export async function tipsOf(accountId: string, fanIds: string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!fanIds.length) return out;
  const rows = await db.all<{ fan_id: string; tips: number }>("SELECT fan_id, SUM(amount) AS tips FROM fan_payments WHERE account_id = ? AND type = 'tip' AND fan_id = ANY(?::text[]) GROUP BY fan_id", [accountId, fanIds]);
  for (const r of rows) out.set(r.fan_id, Number(r.tips));
  return out;
}

export const flowRunsOf = (accountId: string, fanId: string) =>
  db.all<FlowRunView>("SELECT id, flow_name, status, step, started_at, finished_at FROM fan_flow_runs WHERE account_id = ? AND fan_id = ? ORDER BY started_at DESC LIMIT 50", [accountId, fanId]);

/** Adds one fact unless the same one is already there. False when it was a duplicate or the fan already has the most facts allowed. */
export async function addFact(accountId: string, fanId: string, f: { kind: "preference" | "note"; label: string | null; text: string; source: "ai" | "manual" }, max: number): Promise<boolean> {
  const n = await db.run(
    `INSERT INTO fan_facts (account_id, fan_id, kind, label, text, source, created_at)
     SELECT ?, ?, ?, ?, ?, ?, ? WHERE (SELECT COUNT(*) FROM fan_facts WHERE account_id = ? AND fan_id = ?) < ?
       AND NOT EXISTS (SELECT 1 FROM fan_facts WHERE account_id = ? AND fan_id = ? AND kind = ? AND lower(text) = lower(?) AND COALESCE(lower(label), '') = COALESCE(lower(?), ''))`,
    [accountId, fanId, f.kind, f.label, f.text, f.source, Date.now(), accountId, fanId, max, accountId, fanId, f.kind, f.text, f.label],
  );
  return n > 0;
}

/** Only a fact of this account can be removed. */
export const deleteFact = (accountId: string, fanId: string, id: number) => db.run("DELETE FROM fan_facts WHERE id = ? AND account_id = ? AND fan_id = ?", [id, accountId, fanId]);

// ---- who is writing to a chat right now
const WRITING_FOR_MS = 12_000;
/** Notes that this person is writing to the chat, and returns the others who did in the last 12 seconds. */
export async function touchWriting(accountId: string, fanId: string, userId: number, now = Date.now()): Promise<string[]> {
  await db.run("INSERT INTO chat_presence (account_id, fan_id, user_id, at) VALUES (?, ?, ?, ?) ON CONFLICT (account_id, fan_id, user_id) DO UPDATE SET at = excluded.at", [accountId, fanId, userId, now]);
  const rows = await db.all<{ who: string }>(
    "SELECT COALESCE(NULLIF(u.name, ''), u.email) AS who FROM chat_presence p JOIN users u ON u.id = p.user_id WHERE p.account_id = ? AND p.fan_id = ? AND p.user_id <> ? AND p.at > ? ORDER BY p.at DESC",
    [accountId, fanId, userId, now - WRITING_FOR_MS],
  );
  return rows.map((r) => r.who);
}
export async function deleteOldPresence(before: number): Promise<void> {
  await db.run("DELETE FROM chat_presence WHERE at < ?", [before]);
}

/** How many chats (fans who have written) each person holds on this account; the null row is the chats nobody holds. */
export async function assignmentCounts(accountId: string): Promise<{ user_id: number | null; n: number }[]> {
  const rows = await db.all<{ user_id: number | null; n: number }>("SELECT assigned_user_id AS user_id, COUNT(*) AS n FROM fans WHERE account_id = ? AND last_message_at IS NOT NULL GROUP BY assigned_user_id", [accountId]);
  return rows.map((r) => ({ user_id: r.user_id, n: Number(r.n) }));
}
