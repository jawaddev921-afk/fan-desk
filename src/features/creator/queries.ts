import "server-only";
import { db } from "../../lib/db.ts";
import type { BioValues, Rule, RuleGroup } from "./schema.ts";
import type { FanView as Fan } from "../inbox/types.ts";
import { SPEND_VERSION } from "../inbox/queries.ts";
import type { ItemKind, MassSend } from "./types.ts";

type BioRow = { bio: BioValues; train: Record<string, string>; flags: { enabled: boolean; bump: boolean }; targeting: unknown; advanced: unknown; updated_at: number | null };
export async function bioRowOf(accountId: string): Promise<BioRow> {
  return (await db.one<BioRow>("SELECT bio, train, flags, targeting, advanced, updated_at FROM creator_bio WHERE account_id = ?", [accountId])) ?? { bio: {}, train: {}, flags: { enabled: true, bump: false }, targeting: {}, advanced: {}, updated_at: null };
}
const upsert = (column: "bio" | "train" | "flags" | "targeting" | "advanced", accountId: string, value: unknown) =>
  db.run(
    `INSERT INTO creator_bio (account_id, ${column}, updated_at) VALUES (?, ?::jsonb, ?)
     ON CONFLICT (account_id) DO UPDATE SET ${column} = excluded.${column}, updated_at = excluded.updated_at`,
    [accountId, JSON.stringify(value), Date.now()],
  );
export const saveBio = (accountId: string, bio: BioValues) => upsert("bio", accountId, bio);
export const saveTrain = (accountId: string, train: Record<string, string>) => upsert("train", accountId, train);
export const saveTargeting = (accountId: string, targeting: unknown) => upsert("targeting", accountId, targeting);
export const saveAdvanced = (accountId: string, advanced: unknown) => upsert("advanced", accountId, advanced);
export const saveFlags = (accountId: string, flags: BioRow["flags"]) => upsert("flags", accountId, flags);
/** Accounts where "Bump fans" is on (and Jazz is not switched off): all of them, or one owner's. */
export const bumpAccountIds = (ownerId: number | null = null) =>
  db.all<{ account_id: string }>("SELECT b.account_id FROM creator_bio b JOIN accounts a ON a.account_id = b.account_id WHERE (b.flags->>'enabled')::boolean AND (b.flags->>'bump')::boolean AND (?::int IS NULL OR a.user_id = ?)", [ownerId, ownerId]).then((r) => r.map((x) => x.account_id));

/** Whether any account of this owner still needs "a fan came online": it bumps fans, or a live script starts on it. */
export const wantsOnline = async (ownerId: number) =>
  (await bumpAccountIds(ownerId)).length > 0 || !!(await db.one("SELECT 1 AS x FROM creator_items i JOIN accounts a ON a.account_id = i.account_id WHERE a.user_id = ? AND i.kind = 'script' AND i.live = 1 AND i.data->>'startsOn' = 'online'", [ownerId]));

/** The owners with a live script that starts on something OFMAPI has to tell us, and whether one of them starts on "online". */
export const scriptEventOwners = () =>
  db.all<{ user_id: number; online: boolean }>("SELECT a.user_id, bool_or(i.data->>'startsOn' = 'online') AS online FROM creator_items i JOIN accounts a ON a.account_id = i.account_id WHERE i.kind = 'script' AND i.live = 1 AND i.data->>'startsOn' IN ('subscribe', 'resubscribe', 'online', 'like', 'tip', 'buy') GROUP BY a.user_id");

type ItemRow = { id: number; live: number; data: unknown };
export const itemsOf = (accountId: string, kind: ItemKind) => db.all<ItemRow>("SELECT id, live, data FROM creator_items WHERE account_id = ? AND kind = ? ORDER BY id", [accountId, kind]);
export const addItem = (accountId: string, kind: ItemKind, live: boolean, data: unknown) =>
  db.run("INSERT INTO creator_items (account_id, kind, live, data, created_at) VALUES (?, ?, ?, ?::jsonb, ?)", [accountId, kind, live ? 1 : 0, JSON.stringify(data), Date.now()]);
export const updateItem = (accountId: string, id: number, kind: ItemKind, live: boolean, data: unknown) =>
  db.run("UPDATE creator_items SET live = ?, data = ?::jsonb WHERE id = ? AND account_id = ? AND kind = ?", [live ? 1 : 0, JSON.stringify(data), id, accountId, kind]);
export const deleteItem = (accountId: string, id: number) => db.run("DELETE FROM creator_items WHERE id = ? AND account_id = ?", [id, accountId]);
export async function countItems(accountId: string): Promise<Record<ItemKind, number>> {
  const rows = await db.all<{ kind: ItemKind; n: number }>("SELECT kind, COUNT(*) AS n FROM creator_items WHERE account_id = ? GROUP BY kind", [accountId]);
  const out: Record<ItemKind, number> = { update: 0, product: 0, bump: 0, script: 0, sample: 0, fanlist: 0, flow: 0 };
  for (const r of rows) out[r.kind] = r.n;
  return out;
}
/** Live updates that have not run out, for the limit of 7 (and later for the assistant's prompt). */
export async function activeUpdates(accountId: string, exceptId = 0): Promise<number> {
  const r = await db.one<{ n: number }>("SELECT COUNT(*) AS n FROM creator_items WHERE account_id = ? AND kind = 'update' AND live = 1 AND (data->>'endsAt')::bigint > ? AND id <> ?", [accountId, Date.now(), exceptId]);
  return r!.n;
}
export async function itemExists(accountId: string, kind: ItemKind, id: number): Promise<boolean> {
  return !!(await db.one("SELECT 1 FROM creator_items WHERE id = ? AND account_id = ? AND kind = ?", [id, accountId, kind]));
}

/** The kind of a stored item (used to enforce per-kind permissions before mutating). */
export const itemKindOf = async (accountId: string, id: number): Promise<ItemKind | undefined> =>
  (await db.one<{ kind: ItemKind }>("SELECT kind FROM creator_items WHERE account_id = ? AND id = ?", [accountId, id]))?.kind;

// ---- "Request from Creator" links
export const addRequest = (hash: string, accountId: string, expiresAt: number) =>
  db.run("INSERT INTO creator_requests (token_hash, account_id, expires_at, created_at) VALUES (?, ?, ?, ?)", [hash, accountId, expiresAt, Date.now()]);
export const purgeRequests = () => db.run("DELETE FROM creator_requests WHERE expires_at < ?", [Date.now()]);
/** The account a live link belongs to, with the name to show on the page. */
export const requestAccount = (hash: string) =>
  db.one<{ account_id: string; name: string }>(
    "SELECT r.account_id, COALESCE(a.display_name, a.username, 'the creator') AS name FROM creator_requests r JOIN accounts a ON a.account_id = r.account_id WHERE r.token_hash = ? AND r.expires_at > ?",
    [hash, Date.now()],
  );

// ---- fan list members
export const addMembers = (listId: number, fanIds: string[]) =>
  fanIds.length ? db.run("INSERT INTO creator_list_members (list_id, fan_id) SELECT ?, unnest(?::text[]) ON CONFLICT DO NOTHING", [listId, fanIds]) : Promise.resolve(0);
export async function memberCount(listId: number): Promise<number> {
  return (await db.one<{ n: number }>("SELECT COUNT(*) AS n FROM creator_list_members WHERE list_id = ?", [listId]))!.n;
}
/** Adds fans (of this account) to a fan list of this account or takes them off; the new size is kept on the list. Null if the list is not this account's. */
export async function changeMembers(accountId: string, listId: number, fanIds: string[], action: "add" | "remove"): Promise<{ changed: number; count: number } | null> {
  if (!(await db.one("SELECT 1 FROM creator_items WHERE id = ? AND account_id = ? AND kind = 'fanlist'", [listId, accountId]))) return null;
  const mine = (await db.all<{ fan_id: string }>("SELECT fan_id FROM fans WHERE account_id = ? AND fan_id = ANY(?::text[])", [accountId, fanIds])).map((r) => r.fan_id);
  const before = await memberCount(listId);
  if (action === "add") await addMembers(listId, mine);
  else if (mine.length) await db.run("DELETE FROM creator_list_members WHERE list_id = ? AND fan_id = ANY(?::text[])", [listId, mine]);
  const count = await memberCount(listId);
  await db.run("UPDATE creator_items SET data = jsonb_set(jsonb_set(data, '{count}', to_jsonb(?::int)), '{updatedAt}', to_jsonb(?::bigint)) WHERE id = ?", [count, Date.now(), listId]);
  return { changed: Math.abs(count - before), count };
}
/** True if the fan is on any of these lists (of this account: list ids are item ids). */
export async function onAnyList(accountId: string, fanId: string, listIds: number[]): Promise<boolean> {
  if (!listIds.length) return false;
  return !!(await db.one("SELECT 1 FROM creator_list_members m JOIN creator_items i ON i.id = m.list_id WHERE m.fan_id = ? AND i.account_id = ? AND m.list_id = ANY(?::int[])", [fanId, accountId, listIds]));
}
/** Takes one unfinished OnlyFans list copy for a minute (two workers never take the same one). */
export async function claimListSync(): Promise<{ id: number; account_id: string; data: { ofId: string; cursor?: string | null } } | undefined> {
  const now = Date.now();
  return db.one(
    `UPDATE creator_items SET data = jsonb_set(data, '{leaseUntil}', to_jsonb(?::bigint))
     WHERE id = (SELECT id FROM creator_items WHERE kind = 'fanlist' AND (data->>'ofId') IS NOT NULL AND COALESCE((data->>'done')::boolean, true) = false AND COALESCE((data->>'leaseUntil')::bigint, 0) < ? ORDER BY id LIMIT 1 FOR UPDATE SKIP LOCKED)
     RETURNING id, account_id, data`,
    [now + 60_000, now],
  );
}
export const saveListProgress = (id: number, patch: Record<string, unknown>) => db.run("UPDATE creator_items SET data = data || ?::jsonb WHERE id = ?", [JSON.stringify(patch), id]);


// ---- fans matching rules (the Fan Lists page)

const FIELD_SQL: Record<Rule["field"], string> = {
  spend: "total_spend",
  lastMessage: "((? - COALESCE(last_message_at, 0)) / 86400000.0)",
  subscribed: "((? - subscribed_at) / 86400000.0)",
  jazz: "mode",
  escalation: "(handoff_reason IS NOT NULL)",
  expired: "(expires_at < ?)",
};
function condOf(g: RuleGroup, now: number): { sql: string; params: unknown[] } | null {
  const parts: { sql: string; params: unknown[] }[] = [];
  for (const x of g.rules) {
    if ("rules" in x) { const c = condOf(x, now); if (c) parts.push(c); continue; }
    const needsNow = x.field === "lastMessage" || x.field === "subscribed";
    if (x.field === "jazz") parts.push({ sql: "mode = ?", params: [x.value] });
    else if (x.field === "expired") parts.push({ sql: x.value === "yes" ? FIELD_SQL.expired : "(expires_at IS NULL OR expires_at >= ?)", params: [now] }); // ended: has an end date in the past
    else if (x.field === "escalation") parts.push({ sql: `${FIELD_SQL.escalation} = ?`, params: [x.value === "yes"] });
    else parts.push({ sql: `${FIELD_SQL[x.field]} ${x.op} ?`, params: [...(needsNow ? [now] : []), Number(x.value)] });
  }
  return parts.length ? { sql: `(${parts.map((p) => p.sql).join(g.match === "all" ? " AND " : " OR ")})`, params: parts.flatMap((p) => p.params) } : null;
}
type FanRow = { fan_id: string; username: string | null; name: string | null; total_spend: number; last_message_at: number | null; subscribed_at: number | null; expires_at: number | null; last_paid_at: number | null; tier: string | null; has_chat: boolean; mode: string; avatar_url: string | null; stats_at: number | null };
const FAN_SORTS = { spend: "total_spend", joined: "subscribed_at", last: "last_message_at", name: "LOWER(COALESCE(name, username, ''))" } as const;
export type FanSort = keyof typeof FAN_SORTS;
export async function fansMatching(accountId: string, rules: RuleGroup, search: string, now: number, page: { page: number; size: number; desc: boolean; sort?: FanSort } = { page: 1, size: 50, desc: true }, listId?: number) {
  const where = ["account_id = ?"];
  const params: unknown[] = [accountId];
  const c = condOf(rules, now);
  if (c) { where.push(c.sql); params.push(...c.params); }
  if (listId !== undefined) { where.push("fan_id IN (SELECT m.fan_id FROM creator_list_members m JOIN creator_items i ON i.id = m.list_id WHERE m.list_id = ? AND i.account_id = ?)"); params.push(listId, accountId); } // only the members of one list
  const q = search.trim().toLowerCase().slice(0, 60);
  if (q) { where.push("(LOWER(COALESCE(username, '')) LIKE ? OR LOWER(COALESCE(name, '')) LIKE ?)"); params.push(`%${q}%`, `%${q}%`); }
  const sum = await db.one<{ n: number; spend: number; b0: number; b1: number; b2: number; b3: number }>(
    `SELECT COUNT(*) AS n, COALESCE(SUM(total_spend), 0) AS spend,
       COUNT(*) FILTER (WHERE total_spend <= 0) AS b0, COUNT(*) FILTER (WHERE total_spend > 0 AND total_spend < 50) AS b1,
       COUNT(*) FILTER (WHERE total_spend >= 50 AND total_spend < 200) AS b2, COUNT(*) FILTER (WHERE total_spend >= 200) AS b3
     FROM fans WHERE ${where.join(" AND ")}`, params);
  const rows = await db.all<FanRow>(`SELECT fan_id, username, name, total_spend, last_message_at, subscribed_at, expires_at, last_paid_at, tier, has_chat, mode, avatar_url, stats_at FROM fans WHERE ${where.join(" AND ")} ORDER BY ${FAN_SORTS[page.sort ?? "spend"]} ${page.desc ? "DESC" : "ASC"} NULLS LAST, fan_id LIMIT ? OFFSET ?`, [...params, page.size, (page.page - 1) * page.size]);
  return { sum: sum!, rows };
}


/** The names of the lists each of these fans is in (one query for the whole page). */
export async function listNamesOf(accountId: string, fanIds: string[]): Promise<Map<string, string[]>> {
  const out = new Map<string, string[]>();
  if (!fanIds.length) return out;
  const rows = await db.all<{ fan_id: string; name: string }>("SELECT m.fan_id, i.data->>'name' AS name FROM creator_list_members m JOIN creator_items i ON i.id = m.list_id WHERE i.account_id = ? AND i.kind = 'fanlist' AND m.fan_id = ANY(?::text[]) ORDER BY i.id", [accountId, fanIds]);
  for (const r of rows) out.set(r.fan_id, [...(out.get(r.fan_id) ?? []), r.name]);
  return out;
}

/** Accounts that still have fans whose spend was never read, and whether their import (chats or roster) is still running. */
export const accountsWithoutStats = () => db.all<{ account_id: string; busy: boolean }>("SELECT a.account_id, (a.sync_status = 'running' OR a.roster_status = 'running') AS busy FROM accounts a WHERE EXISTS (SELECT 1 FROM fans f WHERE f.account_id = a.account_id AND f.stats_at IS NULL)");
/** Up to `limit` fans of one account whose spend is not known (or was read with an older meaning): the ones with a chat first (newest chat first), then, unless `chatsOnly`, the rest of the roster in id order. */
export async function fansWithoutStatsOf(accountId: string, limit: number, chatsOnly = false): Promise<string[]> {
  const chats = await db.all<{ fan_id: string }>("SELECT fan_id FROM fans WHERE account_id = ? AND has_chat AND (stats_at IS NULL OR stats_v IS DISTINCT FROM ?) ORDER BY last_message_at DESC NULLS LAST LIMIT ?", [accountId, SPEND_VERSION, limit]);
  const rest = chatsOnly || chats.length >= limit ? [] : await db.all<{ fan_id: string }>("SELECT fan_id FROM fans WHERE account_id = ? AND stats_at IS NULL AND NOT has_chat ORDER BY fan_id LIMIT ?", [accountId, limit - chats.length]);
  return [...chats, ...rest].map((r) => r.fan_id);
}

// ---- mass messages (Super Mass)
/** Who a mass message goes to: the fans matching the rules, on any of `lists` (none = no list needed) and on none of `exclude`, the biggest spenders first. */
export async function massAudience(accountId: string, rules: RuleGroup, lists: number[], exclude: number[], now: number, limit: number): Promise<string[]> {
  const c = condOf(rules, now);
  return (await db.all<{ fan_id: string }>(
    `SELECT fan_id FROM fans f WHERE account_id = ? AND fan_id ~ '^[0-9]{1,15}$'${c ? ` AND ${c.sql}` : ""}
       AND (cardinality(?::int[]) = 0 OR EXISTS (SELECT 1 FROM creator_list_members m WHERE m.fan_id = f.fan_id AND m.list_id = ANY(?::int[])))
       AND NOT EXISTS (SELECT 1 FROM creator_list_members m WHERE m.fan_id = f.fan_id AND m.list_id = ANY(?::int[]))
     ORDER BY total_spend DESC, fan_id LIMIT ?`,
    [accountId, ...(c?.params ?? []), lists, lists, exclude, limit],
  )).map((r) => r.fan_id);
}
type MassRow = { id: string; account_id: string; text: string; media: number; price: number; audience: string; recipients: number; schedule_at: number | null; status: MassSend["status"]; queue_id: string | null; error: string | null; by: string | null; created_at: number };
/** Books the send. False when this very send was already booked, or the same words were sent in the last 10 minutes and did not fail. */
export const addMass = async (m: { id: string; accountId: string; text: string; media: number; price: number; audience: string; recipients: number; scheduleAt: number | null; by: number }): Promise<boolean> =>
  (await db.all(
    `INSERT INTO mass_sends (id, account_id, text, media, price, audience, recipients, schedule_at, status, created_by, created_at)
     SELECT ?, ?, ?, ?::int, ?::numeric, ?, ?::int, ?::bigint, 'sending', ?::int, ?::bigint
     WHERE NOT EXISTS (SELECT 1 FROM mass_sends WHERE account_id = ? AND text = ? AND media = ? AND status IN ('sending', 'sent', 'scheduled', 'unknown') AND created_at > ?)
     ON CONFLICT (id) DO NOTHING RETURNING id`,
    [m.id, m.accountId, m.text, m.media, m.price, m.audience, m.recipients, m.scheduleAt, m.by, Date.now(), m.accountId, m.text, m.media, Date.now() - 600_000],
  )).length > 0;
export const setMass = (id: string, status: MassSend["status"], queueId: string | null, error: string | null) =>
  db.run("UPDATE mass_sends SET status = ?, queue_id = COALESCE(?, queue_id), error = ? WHERE id = ?", [status, queueId, error, id]);
export const massOf = (accountId: string, id: string | null = null) =>
  db.all<MassRow>("SELECT s.*, COALESCE(NULLIF(u.name, ''), u.email) AS by FROM mass_sends s LEFT JOIN users u ON u.id = s.created_by WHERE s.account_id = ? AND (?::text IS NULL OR s.id = ?) ORDER BY s.created_at DESC LIMIT 100", [accountId, id, id]);
