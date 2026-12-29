import "server-only";
import crypto from "node:crypto";
import { singleton } from "../../lib/singleton.ts";
import { bus } from "../../lib/events.ts";
import { HttpError, must } from "../../lib/http.ts";
import { setAiEnabled } from "../accounts/queries.ts";
import { apiFor, requireWriter, setOnlineEvents } from "../accounts/service.ts";
import { rateLimit } from "../auth/service.ts";
import * as q from "./queries.ts";
import { getAccount, getConnection } from "../accounts/queries.ts";
import { getFan, herTypicalWords, ledgerRead, jazzMessages, recentPpvs, setFanStats, SPEND_VERSION, tipsOf, widelySent, type Fan } from "../inbox/queries.ts";
import { htmlToText } from "../inbox/service.ts";
import { config } from "../../lib/config.ts";
import { apiMessage } from "../../lib/integrations/ofmapi.ts";
import { asksForStory, BUMP_TRIGGERS, bioEmojis, askedService, buildWriterContext, closestAnswer, cleanAdvanced, cleanGroup, cleanBio, cleanTargeting, fanTurnsSince, isBuiltInSample, MAX_LIVE_UPDATES, type Advanced, type BioValues } from "./schema.ts";
import type { CreatorView, FanPreview, Following, Item, ItemData, ItemKind, MassSend, OfList, SentPpv, VaultFolder } from "./types.ts";

// ---- bio, train and flags
export async function creatorOf(accountId: string): Promise<CreatorView> {
  const [row, counts] = await Promise.all([q.bioRowOf(accountId), q.countItems(accountId)]);
  return { values: row.bio, train: row.train, flags: row.flags, targeting: cleanTargeting(row.targeting), advanced: cleanAdvanced(row.advanced), updatedAt: row.updated_at, counts };
}
/** The master switch on the Creator tab. Off = the assistant writes nothing for this account (default: on). */
export async function creatorEnabled(accountId: string): Promise<boolean> {
  return (await q.bioRowOf(accountId)).flags.enabled;
}
/** "Bump fans" is on, and so is the master switch. */
export async function bumpEnabled(accountId: string): Promise<boolean> {
  const { flags } = await q.bioRowOf(accountId);
  return flags.enabled && flags.bump;
}
export const updateAdvanced = (accountId: string, raw: unknown) => q.saveAdvanced(accountId, cleanAdvanced(raw));
export async function updateTargeting(accountId: string, patch: { chats?: unknown; bump?: unknown }): Promise<void> {
  const cur = cleanTargeting((await q.bioRowOf(accountId)).targeting);
  await q.saveTargeting(accountId, cleanTargeting({ chats: patch.chats ?? cur.chats, bump: patch.bump ?? cur.bump }));
}
export const updateBio = (accountId: string, values: BioValues) => q.saveBio(accountId, cleanBio(values));

export async function updateTrain(accountId: string, key: string, response: string): Promise<void> {
  const custom = /^custom\/(\d{1,9})$/.exec(key);
  if (!isBuiltInSample(key) && !(custom && (await q.itemExists(accountId, "sample", Number(custom[1]))))) throw new HttpError(404, "Unknown sample");
  const { train } = await q.bioRowOf(accountId);
  const text = response.trim();
  if (text) train[key] = text;
  else delete train[key];
  await q.saveTrain(accountId, train);
}

/** Copies the bio answers, or the Train answers to the built-in samples, from another account of the same user. */
export async function copyFrom(what: "bio" | "train", toAccountId: string, fromAccountId: string): Promise<void> {
  const from = await q.bioRowOf(fromAccountId);
  if (what === "bio") {
    await q.saveBio(toAccountId, from.bio);
    return;
  }
  const { train } = await q.bioRowOf(toAccountId);
  for (const [key, v] of Object.entries(from.train)) if (isBuiltInSample(key)) train[key] = v; // custom samples are per account
  await q.saveTrain(toAccountId, train);
}

export async function updateFlags(ownerUserId: number, accountId: string, patch: { enabled?: boolean; bump?: boolean; handleChats?: boolean }): Promise<void> {
  if (patch.handleChats !== undefined) {
    if (patch.handleChats) await requireWriter(ownerUserId); // same rule as the settings form on the Jazz tab
    await setAiEnabled(accountId, patch.handleChats);
    if (!patch.handleChats) await bus.emit("ai:off", accountId);
  }
  const { flags } = await q.bioRowOf(accountId);
  const next = { enabled: patch.enabled ?? flags.enabled, bump: patch.bump ?? flags.bump };
  const was = flags.enabled && flags.bump, is = next.enabled && next.bump;
  if (is && !was) await setOnlineEvents(ownerUserId, true); // first: if OFMAPI refuses, the switch stays off and the screen says why
  await q.saveFlags(accountId, next);
  if (was && !is && !(await q.wantsOnline(ownerUserId))) await setOnlineEvents(ownerUserId, false).catch(() => {}); // events nobody listens to do no harm
}

// ---- items
export async function itemsOf<K extends ItemKind>(accountId: string, kind: K): Promise<Item<K>[]> {
  return (await q.itemsOf(accountId, kind)).map((r) => ({ id: r.id, live: !!r.live, data: r.data as ItemData[K] }));
}
async function checkLimit(accountId: string, kind: ItemKind, live: boolean, data: unknown, id = 0) {
  if (kind === "update" && live && (data as ItemData["update"]).endsAt > Date.now() && (await q.activeUpdates(accountId, id)) >= MAX_LIVE_UPDATES)
    throw new HttpError(400, `You can have up to ${MAX_LIVE_UPDATES} active live updates at a time.`);
}
/** A script that starts on something a fan does needs OFMAPI to tell us: asked for before it goes live, so a refusal is seen on the screen and the script is not saved as running. */
async function listenFor(accountId: string, script: ItemData["script"]): Promise<void> {
  if (!["subscribe", "resubscribe", "online", "like", "tip", "buy"].includes(script.startsOn ?? "")) return;
  const account = await getAccount(accountId);
  const conn = account && (await getConnection(account.user_id));
  if (conn) await setOnlineEvents(account.user_id, conn.online_events || script.startsOn === "online"); // also brings an older webhook up to today's events
}
const EVENTS_CHECK_MS = 6 * 3_600_000;
/** Scripts saved before their events were asked for: brings the webhook up to date by itself, at the start and every few hours. */
export async function syncScriptEvents(now = Date.now()): Promise<void> {
  const state = singleton("script-events", () => ({ at: 0 }));
  if (now - state.at < EVENTS_CHECK_MS) return;
  state.at = now;
  for (const o of await q.scriptEventOwners()) {
    const conn = await getConnection(o.user_id);
    if (conn?.webhook_id) await setOnlineEvents(o.user_id, conn.online_events || o.online).catch((err) => console.error("[worker] script events:", err));
  }
}
export async function createItem(accountId: string, kind: ItemKind, live: boolean, data: unknown): Promise<void> {
  await checkLimit(accountId, kind, live, data);
  if (kind === "script" && live) await listenFor(accountId, data as ItemData["script"]);
  await q.addItem(accountId, kind, live, data);
}
export async function saveItem(accountId: string, id: number, kind: ItemKind, live: boolean, data: unknown): Promise<void> {
  await checkLimit(accountId, kind, live, data, id);
  if (kind === "script" && live) await listenFor(accountId, data as ItemData["script"]);
  if (!(await q.updateItem(accountId, id, kind, live, data))) throw new HttpError(404, "Not found");
}
export async function removeItem(accountId: string, id: number): Promise<void> {
  await q.deleteItem(accountId, id);
  const { train } = await q.bioRowOf(accountId);
  if (train[`custom/${id}`] !== undefined) { // a deleted custom sample takes its answer with it
    delete train[`custom/${id}`];
    await q.saveTrain(accountId, train);
  }
}

// ---- Request from Creator: a link to a page where the creator fills in her own bio
const WEEK = 7 * 24 * 60 * 60 * 1000;
const sha = (token: string) => crypto.createHash("sha256").update(token).digest("hex");
const validToken = (token: string | undefined): token is string => !!token && /^[A-Za-z0-9_-]{43}$/.test(token);

export async function createBioRequest(accountId: string): Promise<string> {
  await q.purgeRequests();
  const token = crypto.randomBytes(32).toString("base64url");
  await q.addRequest(sha(token), accountId, Date.now() + WEEK);
  return token;
}
async function liveRequest(token: string | undefined) {
  if (!validToken(token)) throw new HttpError(404, "This link is not valid.");
  await rateLimit(`bioreq:${sha(token)}`, 60, 10 * 60 * 1000); // the link is a secret, but a guessing or flooding loop still stops
  const r = await q.requestAccount(sha(token));
  if (!r) throw new HttpError(404, "This link is not valid or has expired.");
  return r;
}
export async function requestedBio(token: string | undefined): Promise<{ name: string; values: BioValues }> {
  const r = await liveRequest(token);
  return { name: r.name, values: (await q.bioRowOf(r.account_id)).bio };
}
/** The creator's answers are merged over what is saved, so a question she leaves untouched keeps its answer. */
export async function saveRequestedBio(token: string | undefined, values: BioValues): Promise<void> {
  const r = await liveRequest(token);
  await q.saveBio(r.account_id, cleanBio({ ...(await q.bioRowOf(r.account_id)).bio, ...values }));
}

// ---- Vault: pick media from the creator's own Vault
type VaultCache = Map<string, string>;
const thumbs = () => singleton<VaultCache>("vault-thumbs", () => new Map()); // "account:media id" -> the provider's thumbnail link (links expire, so a miss or a dead link is looked up again)
export type VaultItem = { id: string; type: string; duration: number | null; createdAt: string | null };

/** Remembers the thumbnail links of a listing and returns the items that can be shown. */
function remember(accountId: string, media: unknown): VaultItem[] {
  const cache = thumbs();
  if (cache.size > 3000) cache.clear();
  const items: VaultItem[] = [];
  for (const m of Array.isArray(media) ? media : []) {
    const thumb = m?.downloadUrls?.thumb ?? m?.downloadUrls?.preview;
    if (m?.id == null || !m.canView || m.hasError || typeof thumb !== "string") continue;
    cache.set(`${accountId}:${m.id}`, thumb);
    items.push({ id: String(m.id), type: String(m.type ?? "photo"), duration: typeof m.duration === "number" ? m.duration : null, createdAt: typeof m.createdAt === "string" ? m.createdAt : null });
  }
  return items;
}

export async function vaultPage(userId: number, accountId: string, o: { cursor?: string; folder?: string; type?: string; query?: string } = {}): Promise<{ items: VaultItem[]; cursor: string | null; hasMore: boolean }> {
  const r = await (await apiFor(userId)).vaultMedia(accountId, o);
  if (!r.ok) throw new HttpError(502, "Could not read the Vault right now.");
  return { items: remember(accountId, r.body?.media), cursor: typeof r.body?.cursor === "string" ? r.body.cursor : null, hasMore: !!r.body?.hasMore };
}

const SCAN_PAGES = 6; // up to 240 items are read to find one picture again
const scans = () => singleton<Map<string, Promise<void>>>("vault-scans", () => new Map());
/** Reads the Vault page by page until the item's link is known again (the provider has no "get one item"). One scan per account at a time. */
async function findAgain(userId: number, accountId: string, mediaId: string): Promise<void> {
  const running = scans().get(accountId);
  if (running) return running;
  const job = (async () => {
    let cursor: string | undefined;
    for (let i = 0; i < SCAN_PAGES; i++) {
      const r = await (await apiFor(userId)).vaultMedia(accountId, { cursor });
      if (!r.ok) return;
      remember(accountId, r.body?.media);
      if (thumbs().has(`${accountId}:${mediaId}`) || !r.body?.hasMore || typeof r.body?.cursor !== "string") return;
      cursor = r.body.cursor;
    }
  })().finally(() => scans().delete(accountId));
  scans().set(accountId, job);
  return job;
}

/** The thumbnail of one Vault item, found again (and its link refreshed) if the link is unknown or has expired. */
export async function vaultThumb(userId: number, accountId: string, mediaId: string): Promise<Response | null> {
  const key = `${accountId}:${mediaId}`;
  const fetchIt = async () => {
    const url = thumbs().get(key);
    const res = url ? await (await apiFor(userId)).download(url) : null;
    return res?.ok ? res : null;
  };
  const first = await fetchIt();
  if (first) return first;
  thumbs().delete(key);
  await findAgain(userId, accountId, mediaId);
  return fetchIt();
}

export async function vaultFolders(userId: number, accountId: string): Promise<VaultFolder[]> {
  const r = await (await apiFor(userId)).vaultFolders(accountId);
  if (!r.ok) throw new HttpError(502, "Could not read the Vault folders right now.");
  return (Array.isArray(r.body?.categories) ? r.body.categories : []).filter((c: any) => c?.id != null && c.hasMedia).map((c: any) => ({ id: String(c.id), name: htmlToText(String(c.name ?? "Folder")), photos: Number(c.photosCount) || 0, videos: (Number(c.videosCount) || 0) + (Number(c.gifsCount) || 0), audios: Number(c.audiosCount) || 0 }));
}

/** The creator's own OnlyFans lists (to copy one as a fan list). */
export async function ofLists(userId: number, accountId: string): Promise<OfList[]> {
  const r = await (await apiFor(userId)).lists(accountId);
  if (!r.ok) throw new HttpError(502, "Could not read your OnlyFans lists right now.");
  return (Array.isArray(r.body?.lists) ? r.body.lists : []).filter((l: any) => l?.id != null).map((l: any) => ({ id: String(l.id), name: htmlToText(String(l.name ?? "List")), type: String(l.type ?? ""), usersCount: Number(l.usersCount) || 0 }));
}

const FOLLOWING_PAGES = 10; // the first ten pages of the creators the account follows are enough for a tag list
/** The creators the account follows, for "Tag creator" (a message can tag them as collaborators). */
export async function followingsOf(userId: number, accountId: string): Promise<Following[]> {
  const api = await apiFor(userId);
  const out: Following[] = [];
  let cursor: string | undefined;
  for (let i = 0; i < FOLLOWING_PAGES; i++) {
    const r = await api.followings(accountId, cursor);
    if (!r.ok) throw new HttpError(502, "Could not read the creators you follow right now.");
    for (const f of Array.isArray(r.body?.followings) ? r.body.followings : []) {
      if (typeof f?.id === "number") out.push({ id: f.id, username: f.username ? String(f.username) : null, name: htmlToText(String(f.name || f.username || f.id)), avatar: typeof f.avatar === "string" ? f.avatar : null });
    }
    if (!r.body?.hasMore || !r.body?.cursor) break;
    cursor = String(r.body.cursor);
  }
  return out;
}

/** PPVs sent from this account, from the chats we have stored. */
export async function sentPpvs(accountId: string): Promise<SentPpv[]> {
  return (await recentPpvs(accountId)).map((p) => ({ text: p.text, price: p.price, sentAt: p.sentAt, media: p.media.map((m) => ({ id: String(m.id), type: m.type })) }));
}

/** Best sent PPVs / mass messages: what reached the most fans (a purchase is not linked to one message, so this is reach, not sales). */
export async function widelySentMessages(accountId: string, kind: "best" | "mass"): Promise<SentPpv[]> {
  return (await widelySent(accountId, kind)).map((p) => ({ text: p.text, price: p.price, sentAt: p.sentAt, fans: p.fans, media: p.media.map((m) => ({ id: String(m.id), type: m.type })) }));
}

// ---- fan lists copied from OnlyFans: the members arrive a few pages at a time (the worker calls runListSyncs)
const LIST_CAP = 2000; // the first 2000 members of a list are copied

/** Puts the chosen fans on a list or takes them off (a list made by hand is filled this way). */
export async function changeListMembers(accountId: string, listId: number, fanIds: string[], action: "add" | "remove"): Promise<{ changed: number; count: number }> {
  return must(await q.changeMembers(accountId, listId, fanIds, action));
}

export async function importOfList(userId: number, accountId: string, name: string, ofId: string): Promise<void> {
  const lists = await ofLists(userId, accountId);
  const list = lists.find((l) => l.id === ofId);
  if (!list) throw new HttpError(404, "That OnlyFans list was not found.");
  await q.addItem(accountId, "fanlist", true, { name, ofId, count: 0, total: list.usersCount, done: false, cursor: null });
}

/** One step of copying a list: reads the next pages of members. Safe to call often; a failed step is retried in five minutes. */
export async function runListSyncs(): Promise<void> {
  const row = await q.claimListSync();
  if (!row) return;
  try {
    const account = await getAccount(row.account_id);
    if (!account) throw new Error("account gone");
    const r = await (await apiFor(account.user_id)).listMembers(row.account_id, row.data.ofId, row.data.cursor ?? undefined, 5);
    if (!r.ok) throw new Error(`provider ${r.status}`);
    await q.addMembers(row.id, (Array.isArray(r.body?.users) ? r.body.users : []).filter((u: any) => u?.id != null).map((u: any) => String(u.id)));
    const count = await q.memberCount(row.id);
    const more = !!r.body?.hasMore && typeof r.body?.cursor === "string";
    await q.saveListProgress(row.id, { cursor: more ? r.body.cursor : null, done: !more || count >= LIST_CAP, capped: more && count >= LIST_CAP, count, leaseUntil: 0 });
  } catch (err) {
    console.error("[creator] list copy step failed:", err instanceof Error ? err.message : err);
    await q.saveListProgress(row.id, { leaseUntil: Date.now() + 5 * 60_000 });
  }
}

// ---- real fan data (spend, subscribe date) for the targeting rules
const STATS_TTL = 6 * 60 * 60 * 1000;
/** The fan with spend and subscribe date read from the provider if ours are older than six hours. A provider error keeps what we have. */
async function withStats(userId: number, accountId: string, fan: Fan): Promise<Fan> {
  if (fan.stats_at && fan.stats_v === SPEND_VERSION && Date.now() - fan.stats_at < STATS_TTL) return fan;
  try {
    const api = await apiFor(userId);
    let total: number | null = null;
    let since: number | null = null;
    const spend = await api.fansSpend(accountId, [fan.fan_id]);
    const row = spend.ok ? spend.body?.fans?.[0] : null;
    // Like SuperCreator's Total Spend: tips, PPVs and posts, NOT the subscription fee (a fan who only pays the monthly price has spent nothing extra).
    if (row?.available !== false && typeof row?.total === "number") total = Math.max(0, row.total - (typeof row.subscriptions === "number" ? row.subscriptions : 0));
    if (fan.username) {
      const found = await api.fansSearch(accountId, fan.username);
      const mine = found.ok ? (found.body?.fans ?? []).find((f: any) => String(f?.id) === fan.fan_id) : null;
      if (mine?.subscribedAt && Number.isFinite(Date.parse(mine.subscribedAt))) since = Date.parse(mine.subscribedAt);
    }
    await setFanStats(accountId, fan.fan_id, total, since);
    return (await getFan(accountId, fan.fan_id)) ?? fan;
  } catch {
    return fan;
  }
}

const SPEND_BATCH = 20; // the provider reads up to 20 fans' spend in one call
const SPEND_BATCHES = 10; // calls per account per round
/** Reads the spend of fans that never had it (the import does not fetch it): 20 fans per call, the fans with a chat first, then the roster. A round reads up to 200 fans per account; the provider being busy ends the round. */
export async function runSpendFill(): Promise<void> {
  for (const { account_id, busy } of await q.accountsWithoutStats()) { // while the chats or the roster are being imported only the fans with a chat are read, one call a round: the import's calls go to the import
    const account = await getAccount(account_id);
    if (!account) continue;
    const api = await apiFor(account.user_id, "import");
    for (let i = 0; i < (busy ? 1 : SPEND_BATCHES); i++) {
      const ids = await q.fansWithoutStatsOf(account_id, SPEND_BATCH, busy);
      if (!ids.length) break;
      const r = await api.fansSpend(account_id, ids);
      if (!r.ok) break; // busy or refused: the next round tries again
      const rows = new Map<string, any>((Array.isArray(r.body?.fans) ? r.body.fans : []).map((x: any) => [String(x.fanId), x]));
      for (const id of ids) { // a fan the provider did not answer for is marked as read with no number, so he does not block the rest
        const row = rows.get(id);
        const total = row?.available !== false && typeof row?.total === "number" ? Math.max(0, row.total - (typeof row.subscriptions === "number" ? row.subscriptions : 0)) : null;
        await setFanStats(account_id, id, total, null);
      }
    }
  }
}

/** Why the writer must not handle this fan (a reason to show the team), or null if it may. Checks the "Choose who messages" rules. */
export async function targetingVerdict(userId: number, accountId: string, fanId: string): Promise<string | null> {
  const t = cleanTargeting((await q.bioRowOf(accountId)).targeting).chats;
  const stat = t.highSpender.on || t.newFans.on || t.oldFans.on || t.timeWasters.on;
  if (!stat && !t.excludeLists.length && !t.onlyOnLists) return null;
  if (t.onlyOnLists && !(await q.onAnyList(accountId, fanId, t.onlyLists))) return "not on the fan lists the writer is limited to";
  if (t.excludeLists.length && (await q.onAnyList(accountId, fanId, t.excludeLists))) return "on an excluded fan list";
  if (!stat) return null;
  const found = await getFan(accountId, fanId);
  if (!found) return null;
  const fan = await withStats(userId, accountId, found);
  if (t.highSpender.on && fan.total_spend >= t.highSpender.amount) return `high spender ($${fan.total_spend} spent, limit $${t.highSpender.amount})`;
  if (fan.subscribed_at) {
    const days = (Date.now() - fan.subscribed_at) / 86_400_000;
    if (t.newFans.on && days < t.newFans.days) return `new fan (subscribed ${Math.floor(days)} days ago, limit ${t.newFans.days})`;
    if (t.oldFans.on && days > t.oldFans.days) return `old fan (subscribed ${Math.floor(days)} days ago, limit ${t.oldFans.days})`;
  }
  if (t.timeWasters.on) {
    const w = t.timeWasters;
    const limit = fan.total_spend <= 0 ? w.noSpend : fan.total_spend >= w.overAmount ? w.overAfter : w.underAfter;
    const turns = fanTurnsSince(await jazzMessages(accountId, fanId, 300), fan.last_paid_at);
    if (limit > 0 && turns >= limit) return `time waster (${turns} messages since the last purchase, limit ${limit})`;
  }
  return null;
}

// ---- what the writer is told about the creator
/** The profile text for the writer prompt (Bio, Train answers, live updates, live products) and the product prices it may quote. */
/** The words and phrases the creator told Jazz never to use (the Bio's "avoid words"), lower case. */
export async function avoidWordsOf(accountId: string): Promise<string[]> {
  const v = (await q.bioRowOf(accountId)).bio.avoid_words;
  return (Array.isArray(v) ? v : typeof v === "string" ? v.split(",") : []).map((w) => String(w).trim().toLowerCase()).filter(Boolean);
}

/** Reads every message of the account, and the answer hardly moves: once an hour is enough. */
function typicalWords(accountId: string): Promise<number | null> {
  const seen = singleton("typical-words", () => new Map<string, { at: number; value: Promise<number | null> }>());
  const hit = seen.get(accountId);
  if (hit && Date.now() - hit.at < 60 * 60 * 1000) return hit.value;
  const value = herTypicalWords(accountId);
  seen.set(accountId, { at: Date.now(), value });
  value.catch(() => seen.delete(accountId));
  return value;
}

export async function writerContext(accountId: string, focus?: string, limits?: { maxExamples?: number; maxChars?: number }): Promise<{ text: string; products: ItemData["product"][]; prices: number[]; botAnswer: boolean; lowercase: boolean; emojis: string[]; maxWords: number; fallback: string; closest: string | null; service: { name: string; offered: boolean } | null }> {
  const [typical, row, updates, products, samples, scripts] = await Promise.all([typicalWords(accountId), q.bioRowOf(accountId), itemsOf(accountId, "update"), itemsOf(accountId, "product"), itemsOf(accountId, "sample"), itemsOf(accountId, "script")]);
  const now = Date.now();
  const live = products.filter((p) => p.live);
  return {
    text: buildWriterContext({
      bio: row.bio,
      train: row.train,
      customSamples: samples.map((x) => ({ id: x.id, title: x.data.title, fan: x.data.fan })),
      updates: updates.filter((u) => u.live && u.data.endsAt > now).map((u) => u.data.content),
      products: live.map((p) => p.data),
      scripts: scripts.filter((x) => x.live && (x.data.startsOn ?? "jazz") === "jazz").map((x) => ({ id: x.id, name: x.data.name, trigger: x.data.trigger })), // the writer only picks one; the steps are sent one by one (assistant), like those of the others
      focus,
      typicalWords: typical ?? undefined,
      // a small local model reads about 35 tokens a second on a CPU: a shorter profile is the difference between 15 and 60 seconds
      ...(config.aiProvider === "ollama" ? { maxExamples: 3, maxChars: 3200 } : {}),
      ...limits, // the free demo model has a small per-minute token allowance: a shorter profile
    }),
    products: live.map((p) => p.data),
    prices: live.map((p) => p.data.price),
    service: askedService(row.bio, live.map((p) => p.data), focus ?? ""),
    lowercase: row.bio.capitalization === "Lowercase",
    emojis: bioEmojis(row.bio),
    fallback: closestAnswer(row.train, samples.map((x) => ({ id: x.id, fan: x.data.fan })), focus ?? "") ?? "mm keep going 😏 tell me more",
    closest: closestAnswer(row.train, samples.map((x) => ({ id: x.id, fan: x.data.fan })), focus ?? ""),
    maxWords: Math.min(asksForStory(focus ?? "") ? 60 : 40, Math.max(10, (typical ?? 8) * 2 + 2) * (asksForStory(focus ?? "") ? 2 : 1)), // twice her usual length is already long for her (8 words when we do not know yet); a story or details she is asked for may be twice that
    botAnswer: !!row.bio.not_creator_reply?.toString().trim(), // the creator wrote what to say, so the model may use it
  };
}


// ---- fan list rules: who matches (live preview)
export async function previewFans(accountId: string, rules: unknown, search: string, page: { page: number; size: number; desc: boolean; sort?: q.FanSort } = { page: 1, size: 50, desc: true }, listId?: number): Promise<FanPreview> {
  const { sum, rows } = await q.fansMatching(accountId, cleanGroup(rules), search, Date.now(), page, listId);
  const lists = await q.listNamesOf(accountId, rows.map((r) => r.fan_id));
  const tips = (await ledgerRead(accountId)) ? await tipsOf(accountId, rows.map((r) => r.fan_id)) : null; // null until the whole ledger was read once: a missing tip is not a zero
  return {
    total: sum.n, spend: sum.spend, buckets: [sum.b0, sum.b1, sum.b2, sum.b3],
    fans: rows.map((r) => ({ id: r.fan_id, username: r.username, name: r.name, spend: r.total_spend, spendKnown: r.stats_at != null || r.total_spend > 0, lastMessageAt: r.last_message_at, subscribedAt: r.subscribed_at, expiresAt: r.expires_at, lastPaidAt: r.last_paid_at, tier: r.tier, hasChat: r.has_chat, tips: tips ? (tips.get(r.fan_id) ?? 0) : null, lists: lists.get(r.fan_id) ?? [], human: r.mode === "human", avatar: r.avatar_url })),
  };
}

// ---- bumps: saved messages that start by themselves when a fan does something or his chat goes quiet
export type BumpTrigger = (typeof BUMP_TRIGGERS)[number];
/** The switch of each trigger in Advanced Settings ("Gone quiet" has none: the message itself is live or not). */
const TRIGGER_SWITCH: Partial<Record<BumpTrigger, keyof Advanced["triggers"]>> = { Online: "online", Tipped: "purchase", "Engaged with a post": "engage" };

/** How long a chat must be quiet, and how long to wait after another message of this kind, before we write to a fan who did not write first (Advanced Settings). */
export async function quietRules(accountId: string): Promise<{ gapMs: number; cooldownMs: number }> {
  const adv = cleanAdvanced((await q.bioRowOf(accountId)).advanced);
  return { gapMs: adv.noBumpHours * 3_600_000, cooldownMs: adv.bumpCooldownDays * 24 * 3_600_000 };
}
/** "Keep Jazz on after a payment" (Advanced Settings, off by default). */
export const jazzAfterPayment = async (accountId: string) => cleanAdvanced((await q.bioRowOf(accountId)).advanced).afterPayment === "jazz";
/** The live bumps of one trigger and the account's rules for who may get one, or null when none may start (a switch is off, or there is no such bump). */
export async function bumpsOf(accountId: string, trigger: BumpTrigger) {
  const row = await q.bioRowOf(accountId);
  const adv = cleanAdvanced(row.advanced);
  const own = TRIGGER_SWITCH[trigger];
  if (!row.flags.enabled || !row.flags.bump || (own && !adv.triggers[own])) return null;
  const bumps = (await itemsOf(accountId, "bump")).filter((b) => b.live && b.data.trigger === trigger).map((b) => b.data);
  if (!bumps.length) return null;
  const { newFans, oldFans, excludeLists } = cleanTargeting(row.targeting).bump;
  return { bumps, rules: { gapMs: adv.noBumpHours * 3_600_000, cooldownMs: adv.bumpCooldownDays * 24 * 3_600_000, minDays: newFans.on ? newFans.days : null, maxDays: oldFans.on ? oldFans.days : null, excludeLists } };
}

// ---- mass messages (Super Mass): one message to many fans, only ever started by a person
const MAX_REACH = 100_000; // MassAudience.tsx says the same
export type MassInput = { id: string; text: string; media: { id: string; free?: boolean }[]; tags: number[]; price: number; rules: unknown; lists: number[]; exclude: number[]; audience: string; scheduleAt: number | null };
/** The fans it goes to now. A chosen list that is gone, or still being copied from OnlyFans, stops it: it would reach the wrong people. */
export async function massAudience(accountId: string, m: Pick<MassInput, "rules" | "lists" | "exclude">): Promise<string[]> {
  const known = await itemsOf(accountId, "fanlist");
  for (const id of [...m.lists, ...m.exclude]) {
    const list = known.find((l) => l.id === id);
    if (!list) throw new HttpError(409, "One of the chosen fan lists was deleted. Choose the lists again.");
    if ((list.data as { done?: boolean }).done === false) throw new HttpError(409, `The list "${list.data.name}" is still being copied from OnlyFans. Try again when it is finished.`);
  }
  return q.massAudience(accountId, cleanGroup(m.rules), m.lists, m.exclude, Date.now(), MAX_REACH);
}
/** Sends (or schedules) it once. `expected` is the number of fans the person said yes to: when it would now reach more, nothing is sent. */
export async function sendMass(userId: number, byId: number, accountId: string, m: MassInput, expected: number): Promise<{ status: MassSend["status"]; recipients: number; error: string | null }> {
  if (m.scheduleAt !== null && m.scheduleAt < Date.now() + 60_000) throw new HttpError(400, "That time has already passed. Pick a time that is still ahead.");
  const fans = await massAudience(accountId, m);
  if (!fans.length) throw new HttpError(400, "The audience is empty: nobody would get this.");
  if (fans.length > expected) throw new HttpError(409, `This would now reach ${fans.length.toLocaleString("en-US")} fans, not ${expected.toLocaleString("en-US")}. Nothing was sent: check the audience again.`);
  const free = m.media.filter((x) => x.free).map((x) => Number(x.id));
  if (fans.length === 1 && m.price > 0 && free.length) throw new HttpError(400, "To a single fan OnlyFans cannot send free and paid media together. Make all of it paid or all of it free.");
  const api = await apiFor(userId);
  if (!(await q.addMass({ id: m.id, accountId, text: m.text, media: m.media.length, price: m.price, audience: m.audience, recipients: fans.length, scheduleAt: m.scheduleAt, by: byId }))) throw new HttpError(409, "This message was already sent in the last 10 minutes. Nothing was sent again.");
  const payload = {
    ...(m.text && { text: m.text }), recipients: fans.map(Number),
    ...(m.media.length && { media: m.media.map((x) => Number(x.id)) }), ...(m.tags.length && { tagUsers: m.tags }),
    ...(m.price > 0 && { price: m.price, ...(free.length && { previewMediaIds: free }) }),
    ...(m.scheduleAt !== null && { scheduleAt: new Date(m.scheduleAt).toISOString() }),
  };
  let status: MassSend["status"] = "unknown", queueId: string | null = null, error: string | null = null;
  try {
    const r = await api.massMessage(accountId, payload, m.id);
    const id = r.body?.queueId ?? r.body?.id;
    if (r.ok) { status = m.scheduleAt !== null ? "scheduled" : "sent"; queueId = id != null ? String(id) : null; }
    else { status = [400, 401, 403, 404, 422, 429].includes(r.status) ? "failed" : "unknown"; error = apiMessage(r); } // anything else may still have gone out
  } catch (err) {
    error = `No answer from OnlyFans: ${String(err).slice(0, 200)}`;
  }
  await q.setMass(m.id, status, queueId, error);
  return { status, recipients: fans.length, error };
}
const STUCK_MS = 5 * 60_000;
export async function massSends(accountId: string): Promise<MassSend[]> {
  const now = Date.now();
  return (await q.massOf(accountId)).map((r) => ({
    id: r.id, text: r.text, media: r.media, price: r.price, audience: r.audience, recipients: r.recipients, scheduleAt: r.schedule_at, error: r.error, by: r.by, createdAt: r.created_at,
    status: r.status === "scheduled" && r.schedule_at! <= now ? "sent" : r.status === "sending" && now - r.created_at > STUCK_MS ? "unknown" : r.status,
  }));
}
/** Cancels one that waits for its time. */
export async function cancelMass(userId: number, accountId: string, id: string): Promise<MassSend["status"]> {
  const m = must((await q.massOf(accountId, id))[0], "Not found");
  if (m.status !== "scheduled" || m.schedule_at! <= Date.now() + 30_000) throw new HttpError(409, "It is already on its way or done, so it cannot be cancelled here.");
  if (!m.queue_id) throw new HttpError(409, "OnlyFans gave no number for this message. Cancel it in OnlyFans.");
  const r = await (await apiFor(userId)).cancelMassMessage(accountId, m.queue_id);
  if (!r.ok || r.body?.success !== true) throw new HttpError(502, "OnlyFans did not cancel it. Check it in OnlyFans.");
  await q.setMass(id, "cancelled", null, null);
  return "cancelled";
}
