import "server-only";
import { db } from "../../lib/db.ts";
import { IMPORT_DAILY_CALLS, IMPORT_PAUSED_FOR_GOOD, IMPORT_PAUSES_MS, IMPORT_STRIKE_MEMORY_MS } from "./schema.ts";
import { BUILTIN_ROLES, TEAM_PERMISSIONS, type SendMode, type TeamPermission, type TeamRole } from "./types.ts";

export type Connection = {
  user_id: number;
  key_enc: string;
  key_last4: string;
  team_name: string | null;
  team_slug: string | null;
  credits_balance: number | null;
  webhook_token: string;
  webhook_secret_enc: string;
  webhook_id: string | null;
  webhook_error: string | null;
  webhook_registered_at: number | null;
  /** The webhook also asks for "a fan came online" (an account of this owner bumps fans). */
  online_events: boolean;
  updated_at: number;
};

export type Account = {
  account_id: string;
  user_id: number;
  username: string | null;
  display_name: string | null;
  settings: string;
  ai_enabled: number;
  avatar_url: string | null;
  /** How replies go out, and how bumps do: a person approves each one, or by themselves while the switch is on. */
  send_mode: SendMode;
  bump_mode: SendMode;
  /** Auto-send is paused (by a person or the circuit breaker) since this time; null = not paused. */
  auto_paused_at: number | null;
  auto_pause_reason: string | null;
  auto_paused_by: number | null;
  note: string | null;
  created_at: number;
  sync_status: "idle" | "running" | "done" | "failed";
  sync_cursor: string | null;
  sync_chats: number;
  sync_messages: number;
  sync_old_pages: number;
  sync_started_at: number | null;
  sync_updated_at: number | null;
  sync_lease_until: number | null;
  sync_error: string | null;
  poll_at: number | null;
  roster_status: "idle" | "running" | "done" | "failed";
  roster_cursor: string | null;
  roster_count: number;
  roster_total: number | null;
  roster_updated_at: number | null;
  roster_lease_until: number | null;
  roster_error: string | null;
  pay_status: "idle" | "running" | "done" | "failed";
  pay_cursor: string | null;
  pay_count: number;
  pay_updated_at: number | null;
  pay_lease_until: number | null;
  pay_error: string | null;
  pay_full_at: number | null;
  import_paused_until: number | null;
  import_pause_reason: string | null;
  import_strikes: number;
  import_strike_at: number | null;
  import_day: string | null;
  import_calls: number;
};

export const getAccount = (accountId: string) => db.one<Account>("SELECT * FROM accounts WHERE account_id = ?", [accountId]);

export const accountsOfUser = (userId: number) => db.all<Account>("SELECT * FROM accounts WHERE user_id = ? ORDER BY created_at", [userId]);

/** The only way handlers fetch an account: it must belong to the logged-in user. */
export async function ownedAccount(userId: number, accountId: string): Promise<Account | undefined> {
  const a = await getAccount(accountId);
  return a && a.user_id === userId ? a : undefined;
}

// ---- teams (migration 017, 032, 033)
export type TeamMember = {
  user_id: number;
  status: "pending" | "active";
  role: string;
  permissions: TeamPermission[];
  email: string;
  name: string | null;
  display_name: string | null;
  tags: string[];
  commission_pct: number;
  hourly_rate: number;
  created_at: number;
  removed_at: number | null;
  account_ids: string[];
};

/** Permissions stored as a JSON array; unknown or broken values fall back to the chatter defaults. */
export function parsePermissions(json: string | null | undefined): TeamPermission[] {
  try {
    const raw = JSON.parse(json ?? "[]");
    if (!Array.isArray(raw)) return [...TEAM_PERMISSIONS];
    return TEAM_PERMISSIONS.filter((p) => raw.includes(p));
  } catch {
    return [...TEAM_PERMISSIONS];
  }
}

function parseTags(json: string | null | undefined): string[] {
  try {
    const raw = JSON.parse(json ?? "[]");
    return Array.isArray(raw) ? raw.filter((t): t is string => typeof t === "string") : [];
  } catch {
    return [];
  }
}

export const inviteOf = (ownerId: number) => db.one<{ token_enc: string }>("SELECT token_enc FROM team_invites WHERE owner_id = ?", [ownerId]);
export const ownerOfInvite = async (tokenHash: string) => (await db.one<{ owner_id: number }>("SELECT owner_id FROM team_invites WHERE token_hash = ?", [tokenHash]))?.owner_id;
export async function saveInvite(ownerId: number, tokenHash: string, tokenEnc: string): Promise<void> {
  await db.run(
    "INSERT INTO team_invites (owner_id, token_hash, token_enc, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (owner_id) DO UPDATE SET token_hash = EXCLUDED.token_hash, token_enc = EXCLUDED.token_enc, created_at = EXCLUDED.created_at",
    [ownerId, tokenHash, tokenEnc, Date.now()],
  );
}

export const membershipOf = (userId: number) =>
  db.one<{ owner_id: number; status: "pending" | "active"; role: string; permissions: string }>("SELECT owner_id, status, role, permissions FROM team_members WHERE user_id = ? AND removed_at IS NULL", [userId]);
export async function addPendingMember(userId: number, ownerId: number): Promise<void> {
  // A removed member can join again: drop the old removed row (it has the same primary key) before asking.
  await db.run("DELETE FROM team_members WHERE user_id = ? AND removed_at IS NOT NULL", [userId]);
  await db.run("INSERT INTO team_members (user_id, owner_id, status, created_at) VALUES (?, ?, 'pending', ?)", [userId, ownerId, Date.now()]);
}

type MemberRow = {
  user_id: number;
  status: "pending" | "active";
  role: string;
  permissions: string;
  email: string;
  name: string | null;
  display_name: string | null;
  tags: string;
  commission_pct: number;
  hourly_rate: number;
  created_at: number;
  removed_at: number | null;
};

const MEMBER_SELECT = "SELECT m.user_id, m.status, m.role, m.permissions, m.created_at, m.display_name, m.tags, m.commission_pct, m.hourly_rate, m.removed_at, u.email, u.name FROM team_members m JOIN users u ON u.id = m.user_id";

async function loadMembers(ownerId: number, removed: boolean): Promise<TeamMember[]> {
  const rows = await db.all<MemberRow>(`${MEMBER_SELECT} WHERE m.owner_id = ? AND m.removed_at IS ${removed ? "NOT " : ""}NULL ORDER BY ${removed ? "m.removed_at DESC" : "m.created_at, m.user_id"}`, [ownerId]);
  const links = await db.all<{ user_id: number; account_id: string }>("SELECT a.user_id, a.account_id FROM team_member_accounts a JOIN team_members m ON m.user_id = a.user_id WHERE m.owner_id = ?", [ownerId]);
  return rows.map((r) => ({
    user_id: r.user_id,
    status: r.status,
    role: r.role,
    permissions: parsePermissions(r.permissions),
    email: r.email,
    name: r.display_name?.trim() ? r.display_name : r.name,
    display_name: r.display_name,
    tags: parseTags(r.tags),
    commission_pct: Number(r.commission_pct) || 0,
    hourly_rate: Number(r.hourly_rate) || 0,
    created_at: r.created_at,
    removed_at: r.removed_at ?? null,
    account_ids: links.filter((l) => l.user_id === r.user_id).map((l) => l.account_id),
  }));
}

export const membersOf = (ownerId: number) => loadMembers(ownerId, false);
export const removedMembersOf = (ownerId: number) => loadMembers(ownerId, true);

/** Approve a member of this owner and replace the accounts, role and permissions they have. Returns false when that user is not in this owner's team. */
export async function activateMember(ownerId: number, userId: number, accountIds: string[], role: string, permissions: TeamPermission[]): Promise<boolean> {
  const changed = await db.run("UPDATE team_members SET status = 'active', role = ?, permissions = ? WHERE user_id = ? AND owner_id = ? AND removed_at IS NULL", [role, JSON.stringify(permissions), userId, ownerId]);
  if (!changed) return false;
  await db.run("DELETE FROM team_member_accounts WHERE user_id = ?", [userId]);
  for (const id of accountIds) await db.run("INSERT INTO team_member_accounts (user_id, account_id) VALUES (?, ?)", [userId, id]);
  return true;
}

export const getMemberRow = (ownerId: number, userId: number) =>
  db.one<{ user_id: number; status: "pending" | "active"; role: string; permissions: string; commission_pct: number; hourly_rate: number }>("SELECT user_id, status, role, permissions, commission_pct, hourly_rate FROM team_members WHERE user_id = ? AND owner_id = ? AND removed_at IS NULL", [userId, ownerId]);

/** Like getMemberRow, but for a member who was removed (so they can be restored). */
export const getRemovedMemberRow = (ownerId: number, userId: number) =>
  db.one<{ user_id: number; status: "pending" | "active"; role: string; permissions: string }>("SELECT user_id, status, role, permissions FROM team_members WHERE user_id = ? AND owner_id = ? AND removed_at IS NOT NULL", [userId, ownerId]);

export async function setMemberRole(ownerId: number, userId: number, role: string, permissions: TeamPermission[]): Promise<boolean> {
  return (await db.run("UPDATE team_members SET role = ?, permissions = ? WHERE user_id = ? AND owner_id = ? AND removed_at IS NULL", [role, JSON.stringify(permissions), userId, ownerId])) > 0;
}

export async function setMemberAccounts(userId: number, accountIds: string[]): Promise<void> {
  await db.run("DELETE FROM team_member_accounts WHERE user_id = ?", [userId]);
  for (const id of accountIds) await db.run("INSERT INTO team_member_accounts (user_id, account_id) VALUES (?, ?)", [userId, id]);
}

export async function updateMemberProfile(ownerId: number, userId: number, patch: { displayName?: string | null; tags?: string[]; commissionPct?: number; hourlyRate?: number }): Promise<boolean> {
  const cols: string[] = [];
  const vals: unknown[] = [];
  if (patch.displayName !== undefined) { cols.push("display_name = ?"); vals.push(patch.displayName); }
  if (patch.tags !== undefined) { cols.push("tags = ?"); vals.push(JSON.stringify(patch.tags)); }
  if (patch.commissionPct !== undefined) { cols.push("commission_pct = ?"); vals.push(patch.commissionPct); }
  if (patch.hourlyRate !== undefined) { cols.push("hourly_rate = ?"); vals.push(patch.hourlyRate); }
  if (!cols.length) return (await getMemberRow(ownerId, userId)) !== undefined;
  vals.push(userId, ownerId);
  return (await db.run(`UPDATE team_members SET ${cols.join(", ")} WHERE user_id = ? AND owner_id = ? AND removed_at IS NULL`, vals)) > 0;
}

/** Soft removal: the member is listed under Removed and loses every account at once; `restoreMember` brings them back. */
export async function removeMember(ownerId: number, userId: number): Promise<void> {
  await db.run("UPDATE team_members SET removed_at = ? WHERE user_id = ? AND owner_id = ? AND removed_at IS NULL", [Date.now(), userId, ownerId]);
}

export async function restoreMember(ownerId: number, userId: number): Promise<boolean> {
  return (await db.run("UPDATE team_members SET removed_at = NULL WHERE user_id = ? AND owner_id = ? AND removed_at IS NOT NULL", [userId, ownerId])) > 0;
}

// ---- role definitions (the Role Permissions Table)
type RoleRow = { id: number; name: string; permissions: string; builtin: boolean };

/** Create the built-in roles for an owner who has none yet (or is missing newly added built-ins). A renamed built-in keeps its slot. */
export async function ensureRoles(ownerId: number): Promise<void> {
  const have = new Set((await db.all<{ position: number }>("SELECT position FROM team_roles WHERE owner_id = ? AND builtin = TRUE", [ownerId])).map((r) => r.position));
  const now = Date.now();
  for (let i = 0; i < BUILTIN_ROLES.length; i++) {
    if (have.has(i)) continue;
    const r = BUILTIN_ROLES[i];
    await db.run("INSERT INTO team_roles (owner_id, name, permissions, builtin, position, created_at) VALUES (?, ?, ?, TRUE, ?, ?) ON CONFLICT (owner_id, name) DO NOTHING", [ownerId, r.name, JSON.stringify(r.permissions), i, now]);
  }
}

export async function rolesOf(ownerId: number): Promise<TeamRole[]> {
  await ensureRoles(ownerId);
  const rows = await db.all<RoleRow>("SELECT id, name, permissions, builtin FROM team_roles WHERE owner_id = ? ORDER BY position, id", [ownerId]);
  return rows.map((r) => ({ id: r.id, name: r.name, permissions: parsePermissions(r.permissions), builtin: r.builtin }));
}

export const getRole = (ownerId: number, roleId: number) => db.one<RoleRow>("SELECT id, name, permissions, builtin FROM team_roles WHERE id = ? AND owner_id = ?", [roleId, ownerId]);
export const roleNamed = (ownerId: number, name: string) => db.one<RoleRow>("SELECT id, name, permissions, builtin FROM team_roles WHERE owner_id = ? AND name = ?", [ownerId, name]);
export const roleNamedCI = (ownerId: number, name: string) => db.one<RoleRow>("SELECT id, name, permissions, builtin FROM team_roles WHERE owner_id = ? AND LOWER(name) = LOWER(?)", [ownerId, name]);

export async function insertRole(ownerId: number, name: string, permissions: TeamPermission[]): Promise<TeamRole> {
  const row = await db.one<{ id: number }>("INSERT INTO team_roles (owner_id, name, permissions, builtin, position, created_at) VALUES (?, ?, ?, FALSE, (SELECT COALESCE(MAX(position), 0) + 1 FROM team_roles WHERE owner_id = ?), ?) RETURNING id", [ownerId, name, JSON.stringify(permissions), ownerId, Date.now()]);
  return { id: row!.id, name, permissions, builtin: false };
}

export async function renameRole(ownerId: number, roleId: number, name: string): Promise<boolean> {
  return (await db.run("UPDATE team_roles SET name = ? WHERE id = ? AND owner_id = ?", [name, roleId, ownerId])) > 0;
}

export async function setRolePermissions(ownerId: number, roleId: number, permissions: TeamPermission[]): Promise<boolean> {
  return (await db.run("UPDATE team_roles SET permissions = ? WHERE id = ? AND owner_id = ?", [JSON.stringify(permissions), roleId, ownerId])) > 0;
}

export const syncMembersOfRole = (ownerId: number, role: string, permissions: TeamPermission[]) =>
  db.run("UPDATE team_members SET permissions = ? WHERE owner_id = ? AND role = ?", [JSON.stringify(permissions), ownerId, role]);

export const renameMembersRole = (ownerId: number, oldName: string, newName: string) =>
  db.run("UPDATE team_members SET role = ? WHERE owner_id = ? AND role = ?", [newName, ownerId, oldName]);

export const reassignMembersRole = (ownerId: number, oldName: string, newName: string, permissions: TeamPermission[]) =>
  db.run("UPDATE team_members SET role = ?, permissions = ? WHERE owner_id = ? AND role = ?", [newName, JSON.stringify(permissions), ownerId, oldName]);

export const deleteRole = async (ownerId: number, roleId: number): Promise<boolean> =>
  (await db.run("DELETE FROM team_roles WHERE id = ? AND owner_id = ? AND builtin = FALSE", [roleId, ownerId])) > 0;

/** The accounts an approved chatter may use (only those of the owner who approved them). */
export const accountsOfMember = (userId: number) =>
  db.all<Account>(
    `SELECT a.* FROM accounts a JOIN team_member_accounts t ON t.account_id = a.account_id JOIN team_members m ON m.user_id = t.user_id
     WHERE t.user_id = ? AND m.status = 'active' AND m.removed_at IS NULL AND a.user_id = m.owner_id ORDER BY a.created_at`,
    [userId],
  );

/** All accounts an approved member may open: assigned accounts, or every owner account with All Creators Access; one account only without Multi-account Inbox. */
export async function accessibleAccounts(userId: number): Promise<Account[]> {
  const m = await membershipOf(userId);
  if (!m || m.status !== "active") return [];
  const perms = parsePermissions(m.permissions);
  const base = perms.includes("workspace.all_creators") ? await accountsOfUser(m.owner_id) : await accountsOfMember(userId);
  return perms.includes("workspace.multi_account_inbox") ? base : base.slice(0, 1);
}

/** The account for a member endpoint: owner's own account (always), or a member account with at least one of `permissions`. */
export async function accountForMember(userId: number, accountId: string, permissions: readonly TeamPermission[]): Promise<Account | undefined> {
  const a = await getAccount(accountId);
  if (!a) return undefined;
  if (a.user_id === userId) return a;
  const m = await membershipOf(userId);
  if (!m || m.status !== "active" || m.owner_id !== a.user_id) return undefined;
  const perms = parsePermissions(m.permissions);
  if (!permissions.some((p) => perms.includes(p))) return undefined;
  const all = perms.includes("workspace.all_creators");
  if (!all) {
    const assigned = await db.one<{ ok: number }>("SELECT 1 AS ok FROM team_member_accounts WHERE user_id = ? AND account_id = ?", [userId, accountId]);
    if (!assigned) return undefined;
  }
  if (!perms.includes("workspace.multi_account_inbox")) {
    const base = all ? await accountsOfUser(m.owner_id) : await accountsOfMember(userId);
    if (base[0]?.account_id !== accountId) return undefined;
  }
  return a;
}

/** The account for an endpoint a chatter may also use: the owner's own account, or one assigned to an approved chatter with that permission. */
export const accessibleAccount = (userId: number, accountId: string, permission: TeamPermission | readonly TeamPermission[] = "inbox.view"): Promise<Account | undefined> =>
  accountForMember(userId, accountId, Array.isArray(permission) ? permission : [permission as TeamPermission]);

/** The owner's name and email for the Team page (a member manager sees who owns the workspace). */
const userContact = (userId: number) => db.one<{ name: string | null; email: string }>("SELECT name, email FROM users WHERE id = ?", [userId]);

export const getConnection = (userId: number) => db.one<Connection>("SELECT * FROM connections WHERE user_id = ?", [userId]);

export const getConnectionByToken = (token: string) => db.one<Connection>("SELECT * FROM connections WHERE webhook_token = ?", [token]);

export async function setAccountNote(accountId: string, note: string | null): Promise<void> {
  await db.run("UPDATE accounts SET note = ? WHERE account_id = ?", [note, accountId]);
}

export async function disableAi(accountId: string): Promise<void> {
  await db.run("UPDATE accounts SET ai_enabled = 0 WHERE account_id = ?", [accountId]);
}

export async function deleteConnection(userId: number): Promise<void> {
  await db.run("DELETE FROM connections WHERE user_id = ?", [userId]);
}

/** Replace the key of an existing connection (values are already encrypted). */
export async function updateConnectionKey(
  userId: number,
  c: { keyEnc: string; last4: string; teamName: string | null; teamSlug: string | null; credits: number | null; webhookId: string | null },
): Promise<void> {
  await db.run(
    "UPDATE connections SET key_enc = ?, key_last4 = ?, team_name = ?, team_slug = ?, credits_balance = ?, webhook_id = ?, updated_at = ? WHERE user_id = ?",
    [c.keyEnc, c.last4, c.teamName, c.teamSlug, c.credits, c.webhookId, Date.now(), userId],
  );
}

export async function insertConnection(
  userId: number,
  c: { keyEnc: string; last4: string; teamName: string | null; teamSlug: string | null; credits: number | null; webhookToken: string; webhookSecretEnc: string },
): Promise<void> {
  await db.run(
    `INSERT INTO connections (user_id, key_enc, key_last4, team_name, team_slug, credits_balance, webhook_token, webhook_secret_enc, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [userId, c.keyEnc, c.last4, c.teamName, c.teamSlug, c.credits, c.webhookToken, c.webhookSecretEnc, Date.now()],
  );
}

export async function setWebhookError(userId: number, error: string): Promise<void> {
  await db.run("UPDATE connections SET webhook_error = ? WHERE user_id = ?", [error, userId]);
}

/** The webhook now exists at the provider; `secretEnc` is the signing secret it returned (encrypted), which later deliveries are checked against. */
export async function setWebhookRegistered(userId: number, webhookId: string | null, secretEnc: string): Promise<void> {
  await db.run("UPDATE connections SET webhook_id = ?, webhook_secret_enc = ?, webhook_error = NULL, webhook_registered_at = ? WHERE user_id = ?", [webhookId, secretEnc, Date.now(), userId]);
}

export const setAccountAvatar = (accountId: string, url: string) => db.run("UPDATE accounts SET avatar_url = ? WHERE account_id = ?", [url, accountId]);

export async function updateAccountProfile(accountId: string, username: string | null, displayName: string | null): Promise<void> {
  await db.run("UPDATE accounts SET username = ?, display_name = ? WHERE account_id = ?", [username, displayName, accountId]);
}

export async function insertAccount(accountId: string, userId: number, username: string | null, displayName: string | null, settingsJson: string): Promise<void> {
  const now = Date.now();
  // A new account starts its first import right away (the worker picks it up): the user pastes the key and watches the chats arrive.
  await db.run("INSERT INTO accounts (account_id, user_id, username, display_name, settings, created_at, sync_status, sync_started_at, sync_updated_at) VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?)", [
    accountId,
    userId,
    username,
    displayName,
    settingsJson,
    now,
    now,
    now,
  ]);
}

export const setAiEnabled = (accountId: string, on: boolean) => db.run("UPDATE accounts SET ai_enabled = ? WHERE account_id = ?", [on ? 1 : 0, accountId]);
export const setSendModes = (accountId: string, replies: SendMode, bumps: SendMode) => db.run("UPDATE accounts SET send_mode = ?, bump_mode = ? WHERE account_id = ?", [replies, bumps, accountId]);
export const setOnlineWanted = (userId: number, on: boolean) => db.run("UPDATE connections SET online_events = ? WHERE user_id = ?", [on, userId]);

/** Pause auto-send. False when it was already paused (the first reason is kept, so a breaker that keeps firing does not rewrite it). */
export async function setAutoPaused(accountId: string, reason: string, byUserId: number | null): Promise<boolean> {
  return (await db.run("UPDATE accounts SET auto_paused_at = ?, auto_pause_reason = ?, auto_paused_by = ? WHERE account_id = ? AND auto_paused_at IS NULL", [Date.now(), reason.slice(0, 300), byUserId, accountId])) > 0;
}
export async function clearAutoPaused(accountId: string): Promise<boolean> {
  return (await db.run("UPDATE accounts SET auto_paused_at = NULL, auto_pause_reason = NULL, auto_paused_by = NULL WHERE account_id = ? AND auto_paused_at IS NOT NULL", [accountId])) > 0;
}

export async function saveSettings(accountId: string, settingsJson: string, aiEnabled: boolean, sendMode: SendMode): Promise<void> {
  await db.run("UPDATE accounts SET settings = ?, ai_enabled = ?, send_mode = ? WHERE account_id = ?", [settingsJson, aiEnabled ? 1 : 0, sendMode, accountId]);
}

// ---- background sync state (the sync itself is in the inbox feature)
/** Starts (or restarts) the account's import from the newest chat. False if one is already running. */
export async function startAccountSync(accountId: string): Promise<boolean> {
  const now = Date.now();
  const changed = await db.run(
    `UPDATE accounts SET sync_status = 'running', sync_cursor = NULL, sync_chats = 0, sync_messages = 0, sync_old_pages = 0,
       sync_started_at = ?, sync_updated_at = ?, sync_lease_until = NULL, sync_error = NULL
     WHERE account_id = ? AND sync_status != 'running'`,
    [now, now, accountId],
  );
  return changed > 0;
}

/** Claims up to 2 running syncs nobody holds, for `leaseMs` (SKIP LOCKED: two workers never take the same account). */
export const claimRunningSyncs = (leaseMs: number) =>
  db.all<Account>(
    `UPDATE accounts SET sync_lease_until = ? WHERE account_id IN (
       SELECT account_id FROM accounts WHERE sync_status = 'running' AND (sync_lease_until IS NULL OR sync_lease_until < ?) AND (import_paused_until IS NULL OR import_paused_until < ?) AND NOT (import_day = ? AND import_calls >= ?)
       ORDER BY sync_started_at LIMIT 2 FOR UPDATE SKIP LOCKED)
     RETURNING *`,
    [Date.now() + leaseMs, Date.now(), Date.now(), utcDay(), IMPORT_DAILY_CALLS],
  );

export async function saveSyncProgress(
  accountId: string,
  p: { cursor: string | null; chats: number; messages: number; oldPages: number; status: "running" | "done" },
): Promise<void> {
  await db.run(
    "UPDATE accounts SET sync_cursor = ?, sync_chats = ?, sync_messages = ?, sync_old_pages = ?, sync_status = ?, sync_updated_at = ?, sync_lease_until = NULL, sync_error = NULL WHERE account_id = ?",
    [p.cursor, p.chats, p.messages, p.oldPages, p.status, Date.now(), accountId],
  );
}

// ---- the safe import (migration 028): a pause, strikes and the day's calls
const utcDay = (at = Date.now()) => new Date(at).toISOString().slice(0, 10);
/** Why the import of this account must not call OnlyFans right now (and until when), or null. */
export async function importBlock(accountId: string, now = Date.now()): Promise<{ until: number; reason: string } | null> {
  const a = await db.one<Pick<Account, "import_paused_until" | "import_pause_reason" | "import_day" | "import_calls">>("SELECT import_paused_until, import_pause_reason, import_day, import_calls FROM accounts WHERE account_id = ?", [accountId]);
  if (!a) return null;
  if (a.import_paused_until != null && a.import_paused_until > now) return { until: a.import_paused_until, reason: a.import_pause_reason ?? "The import is paused." };
  if (a.import_day === utcDay(now) && a.import_calls >= IMPORT_DAILY_CALLS) return { until: Date.parse(utcDay(now)) + 86_400_000, reason: `Today's import budget (${IMPORT_DAILY_CALLS.toLocaleString("en-US")} calls) is used up; it goes on tomorrow.` };
  return null;
}
/** Counts import calls (a request for several pages counts as that many). */
export const countImportCalls = (accountId: string, n: number, now = Date.now()) =>
  db.run("UPDATE accounts SET import_calls = CASE WHEN import_day = ? THEN import_calls + ? ELSE ? END, import_day = ? WHERE account_id = ?", [utcDay(now), n, n, utcDay(now), accountId]);
/** OnlyFans warned (too many requests, a refused session): pause, longer each time within a day; the fourth time only the owner can resume. Returns the end of the pause. */
export async function tripImport(accountId: string, reason: string, now = Date.now()): Promise<number> {
  const a = await db.one<Pick<Account, "import_strikes" | "import_strike_at">>("SELECT import_strikes, import_strike_at FROM accounts WHERE account_id = ?", [accountId]);
  const strikes = (a && a.import_strike_at != null && now - a.import_strike_at < IMPORT_STRIKE_MEMORY_MS ? a.import_strikes : 0) + 1;
  const pause = IMPORT_PAUSES_MS[strikes - 1];
  const until = pause == null ? IMPORT_PAUSED_FOR_GOOD : now + pause;
  await db.run("UPDATE accounts SET import_strikes = ?, import_strike_at = ?, import_paused_until = ?, import_pause_reason = ? WHERE account_id = ?", [strikes, now, until, (pause == null ? `${reason} (strike ${strikes}: paused until you resume it)` : `${reason} (strike ${strikes} of ${IMPORT_PAUSES_MS.length})`).slice(0, 300), accountId]);
  return until;
}
/** The owner stops the import for good, or starts it again (strikes are forgotten). */
export const pauseImport = (accountId: string) => db.run("UPDATE accounts SET import_paused_until = ?, import_pause_reason = 'Paused by you.' WHERE account_id = ?", [IMPORT_PAUSED_FOR_GOOD, accountId]);
export const resumeImport = (accountId: string) => db.run("UPDATE accounts SET import_paused_until = NULL, import_pause_reason = NULL, import_strikes = 0, import_strike_at = NULL WHERE account_id = ?", [accountId]);

// ---- the fan roster import (migration 026): every subscriber, read a request at a time
const DAY_MS = 24 * 60 * 60 * 1000;
/** Starts the roster of accounts that never had one (once their chats are imported), and again a day after it finished or six hours after it failed. */
export async function startDueRosters(now = Date.now()): Promise<void> {
  await db.run(
    `UPDATE accounts SET roster_status = 'running', roster_cursor = NULL, roster_count = 0, roster_updated_at = ?, roster_lease_until = NULL, roster_error = NULL
     WHERE (roster_status = 'idle' AND sync_status = 'done') OR (roster_status = 'done' AND roster_updated_at < ?) OR (roster_status = 'failed' AND roster_updated_at < ?)`,
    [now, now - DAY_MS, now - 6 * 60 * 60 * 1000],
  );
}
/** "Sync now" also reads the roster again. */
export const startRoster = (accountId: string) =>
  db.run("UPDATE accounts SET roster_status = 'running', roster_cursor = NULL, roster_count = 0, roster_updated_at = ?, roster_lease_until = NULL, roster_error = NULL WHERE account_id = ? AND roster_status <> 'running'", [Date.now(), accountId]);
/** The running rosters nobody is working on (a step holds one for `leaseMs`; the pace between steps is the lease left after a step). */
export const claimRosters = (leaseMs: number) =>
  db.all<Account>(
    `UPDATE accounts SET roster_lease_until = ? WHERE account_id IN (
       SELECT account_id FROM accounts WHERE roster_status = 'running' AND sync_status <> 'running' AND (roster_lease_until IS NULL OR roster_lease_until < ?) AND (import_paused_until IS NULL OR import_paused_until < ?) AND NOT (import_day = ? AND import_calls >= ?)
       ORDER BY roster_updated_at LIMIT 3 FOR UPDATE SKIP LOCKED)
     RETURNING *`,
    [Date.now() + leaseMs, Date.now(), Date.now(), utcDay(), IMPORT_DAILY_CALLS],
  );
// ---- the payment ledger import (migration 031): every tip and purchase, read a request at a time after the chats
const HOUR_MS = 60 * 60 * 1000;
/** Starts the ledger of accounts whose chats are imported and which never had one, again an hour after it finished (a walk that stops at the first page it knows), and six hours after it failed. */
export async function startDuePayments(now = Date.now()): Promise<void> {
  await db.run(
    `UPDATE accounts SET pay_status = 'running', pay_cursor = NULL, pay_updated_at = ?, pay_lease_until = NULL, pay_error = NULL
     WHERE (pay_status = 'idle' AND (sync_status = 'done' OR sync_cursor = 'history')) OR (pay_status = 'done' AND pay_updated_at < ?) OR (pay_status = 'failed' AND pay_updated_at < ?)`,
    [now, now - HOUR_MS, now - 6 * HOUR_MS],
  );
}
/** The running ledgers nobody is working on: not while the first walk reads the active chats, but beside the history rounds (sync_cursor 'history'): money before old messages. */
export const claimPayments = (leaseMs: number) =>
  db.all<Account>(
    `UPDATE accounts SET pay_lease_until = ? WHERE account_id IN (
       SELECT account_id FROM accounts WHERE pay_status = 'running' AND (sync_status <> 'running' OR sync_cursor = 'history') AND (pay_lease_until IS NULL OR pay_lease_until < ?) AND (import_paused_until IS NULL OR import_paused_until < ?) AND NOT (import_day = ? AND import_calls >= ?)
       ORDER BY pay_updated_at LIMIT 3 FOR UPDATE SKIP LOCKED)
     RETURNING *`,
    [Date.now() + leaseMs, Date.now(), Date.now(), utcDay(), IMPORT_DAILY_CALLS],
  );
export const savePaymentProgress = (accountId: string, p: { cursor: string | null; added: number; status: "running" | "done"; paceMs: number }) =>
  db.run(
    `UPDATE accounts SET pay_cursor = ?, pay_count = pay_count + ?, pay_status = ?, pay_updated_at = ?, pay_lease_until = ?, pay_error = NULL,
       pay_full_at = CASE WHEN ? = 'done' AND pay_full_at IS NULL THEN ? ELSE pay_full_at END WHERE account_id = ?`,
    [p.cursor, p.added, p.status, Date.now(), p.status === "running" ? Date.now() + p.paceMs : null, p.status, Date.now(), accountId],
  );
/** A ledger step failed: try again in `retryAfterMs`, or give up (status failed) when it is null. */
export const recordPaymentError = (accountId: string, error: string, retryAfterMs: number | null) =>
  db.run("UPDATE accounts SET pay_error = ?, pay_status = ?, pay_updated_at = ?, pay_lease_until = ? WHERE account_id = ?", [error.slice(0, 300), retryAfterMs == null ? "failed" : "running", Date.now(), retryAfterMs == null ? null : Date.now() + retryAfterMs, accountId]);

export const saveRosterProgress = (accountId: string, p: { cursor: string | null; count: number; total: number | null; status: "running" | "done"; paceMs: number }) =>
  db.run("UPDATE accounts SET roster_cursor = ?, roster_count = ?, roster_total = COALESCE(?, roster_total), roster_status = ?, roster_updated_at = ?, roster_lease_until = ?, roster_error = NULL WHERE account_id = ?",
    [p.cursor, p.count, p.total, p.status, Date.now(), p.status === "running" ? Date.now() + p.paceMs : null, accountId]);
/** A roster step failed: try again in `retryAfterMs`, or give up (status failed) when it is null. */
export const recordRosterError = (accountId: string, error: string, retryAfterMs: number | null) =>
  db.run("UPDATE accounts SET roster_error = ?, roster_status = ?, roster_updated_at = ?, roster_lease_until = ? WHERE account_id = ?", [error.slice(0, 300), retryAfterMs == null ? "failed" : "running", Date.now(), retryAfterMs == null ? null : Date.now() + retryAfterMs, accountId]);

/** A step failed: remember why. `retryAfterMs` keeps the sync running and tries again later; null gives up (status failed). */
export async function recordSyncError(accountId: string, error: string, retryAfterMs: number | null): Promise<void> {
  const now = Date.now();
  await db.run("UPDATE accounts SET sync_error = ?, sync_status = ?, sync_updated_at = ?, sync_lease_until = ? WHERE account_id = ?", [
    error.slice(0, 300),
    retryAfterMs == null ? "failed" : "running",
    now,
    retryAfterMs == null ? null : now + retryAfterMs,
    accountId,
  ]);
}

/** Removes the user's accounts (their chats are removed by the inbox and assistant features, which hear `connection:removed`). */
export async function deleteAccountsOfUser(userId: number): Promise<void> {
  await db.run("DELETE FROM accounts WHERE user_id = ?", [userId]);
}

// ---- live polling (the work is in the inbox feature)
/** Claims up to 3 connected accounts (first import done) whose inbox is due to be looked at, and sets their next time. SKIP LOCKED: two workers never poll the same account. */
export const claimPolls = (everyMs: number) =>
  db.all<Account>(
    `UPDATE accounts SET poll_at = ? WHERE account_id IN (
       SELECT a.account_id FROM accounts a JOIN connections c ON c.user_id = a.user_id
       WHERE a.sync_status = 'done' AND (a.poll_at IS NULL OR a.poll_at <= ?)
       ORDER BY a.poll_at NULLS FIRST LIMIT 3 FOR UPDATE OF a SKIP LOCKED)
     RETURNING *`,
    [Date.now() + everyMs, Date.now()],
  );

/** Look at this account's inbox as soon as possible (a webhook just said something happened). */
export async function requestPoll(accountId: string): Promise<void> {
  await db.run("UPDATE accounts SET poll_at = 0 WHERE account_id = ?", [accountId]);
}

// ---- the user's own Venice key (encrypted; the plain key never leaves accounts/service.ts)
export type AiKeyRow = { user_id: number; key_enc: string; key_last4: string; model: string | null; created_at: number };
export const getAiKey = (userId: number) => db.one<AiKeyRow>("SELECT * FROM ai_keys WHERE user_id = ?", [userId]);
export const saveAiKey = (userId: number, keyEnc: string, last4: string, model: string | null) =>
  db.run("INSERT INTO ai_keys (user_id, key_enc, key_last4, model, created_at) VALUES (?, ?, ?, ?, ?) ON CONFLICT (user_id) DO UPDATE SET key_enc = EXCLUDED.key_enc, key_last4 = EXCLUDED.key_last4, model = EXCLUDED.model, created_at = EXCLUDED.created_at", [userId, keyEnc, last4, model, Date.now()]);
export const deleteAiKey = (userId: number) => db.run("DELETE FROM ai_keys WHERE user_id = ?", [userId]);


// ---- chatter groups (migration 035)
export type TeamGroupWeight = { userId: number; weight: number };
export type TeamGroup = { id: number; owner_id: number; name: string; created_at: number; member_ids: number[]; weights: TeamGroupWeight[] };

export async function groupsOf(ownerId: number): Promise<TeamGroup[]> {
  const groups = await db.all<{ id: number; owner_id: number; name: string; created_at: number; weights_json?: string | null }>("SELECT id, owner_id, name, created_at, weights_json FROM team_groups WHERE owner_id = ? ORDER BY created_at, id", [ownerId]);
  const rows = await db.all<{ group_id: number; user_id: number }>("SELECT gm.group_id, gm.user_id FROM team_group_members gm JOIN team_groups g ON g.id = gm.group_id WHERE g.owner_id = ?", [ownerId]);
  return groups.map((g) => {
    let weights: TeamGroupWeight[] = [];
    try { weights = JSON.parse(g.weights_json || "[]"); } catch {}
    return { ...g, member_ids: rows.filter((r) => r.group_id === g.id).map((r) => r.user_id), weights: Array.isArray(weights) ? weights.filter((w: any) => Number.isInteger(w?.userId) && Number.isInteger(w?.weight)) : [] };
  });
}

export async function createGroup(ownerId: number, name: string): Promise<number> {
  const row = await db.one<{ id: number }>("INSERT INTO team_groups (owner_id, name, created_at) VALUES (?, ?, ?) RETURNING id", [ownerId, name, Date.now()]);
  return row!.id;
}

export const renameGroup = (ownerId: number, id: number, name: string) => db.run("UPDATE team_groups SET name = ? WHERE id = ? AND owner_id = ?", [name, id, ownerId]);
export const deleteGroup = (ownerId: number, id: number) => db.run("DELETE FROM team_groups WHERE id = ? AND owner_id = ?", [id, ownerId]);

export async function setGroupMembers(ownerId: number, groupId: number, userIds: number[]): Promise<void> {
  const g = await db.one<{ id: number }>("SELECT id FROM team_groups WHERE id = ? AND owner_id = ?", [groupId, ownerId]);
  if (!g) return;
  await db.run("DELETE FROM team_group_members WHERE group_id = ?", [groupId]);
  for (const uid of [...new Set(userIds)]) await db.run("INSERT INTO team_group_members (group_id, user_id) VALUES (?, ?) ON CONFLICT DO NOTHING", [groupId, uid]);
}

export async function setGroupWeights(ownerId: number, groupId: number, weights: TeamGroupWeight[]): Promise<void> {
  const clean = weights.filter((w) => Number.isInteger(w.userId) && Number.isInteger(w.weight) && w.weight >= 1 && w.weight <= 100).map((w) => ({ userId: w.userId, weight: w.weight }));
  await db.run("UPDATE team_groups SET weights_json = ? WHERE id = ? AND owner_id = ?", [JSON.stringify(clean), groupId, ownerId]);
}


// ---- workspace activity log and chatter performance
export async function addActivity(ownerId: number, actorId: number | null, action: string, detail: string, ev: { accountId?: string; fanId?: string; severity?: string } = {}): Promise<void> {
  await db.run("INSERT INTO team_activity (owner_id, actor_id, action, detail, created_at, account_id, fan_id, severity) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", [ownerId, actorId, action, detail.slice(0, 300), Date.now(), ev.accountId ?? null, ev.fanId ?? null, ev.severity ?? "info"]);
}

export const activityOf = (ownerId: number, viewerId: number, limit: number) =>
  db.all<{ id: number; action: string; detail: string; created_at: number; actor: string | null; severity: string; account_id: string | null; fan_id: string | null }>(
    "SELECT a.id, a.action, a.detail, a.created_at, a.severity, a.account_id, a.fan_id, COALESCE(NULLIF(m.display_name, ''), u.name, u.email) AS actor FROM team_activity a LEFT JOIN users u ON u.id = a.actor_id LEFT JOIN team_members m ON m.user_id = a.actor_id AND m.owner_id = a.owner_id WHERE a.owner_id = ? AND (a.action <> 'member.pay' OR a.owner_id = ? OR a.actor_id = ?) ORDER BY a.created_at DESC, a.id DESC LIMIT ?",
    [ownerId, viewerId, viewerId, limit],
  );

/** The "chat went to a person" events of one account since a time, newest first (the detail reads "<fan>: <reason>"). */
export const escalationEvents = (ownerId: number, accountId: string, since: number, limit: number) =>
  db.all<{ detail: string; created_at: number }>("SELECT detail, created_at FROM team_activity WHERE owner_id = ? AND account_id = ? AND action = 'fan.escalated' AND created_at > ? ORDER BY created_at DESC LIMIT ?", [ownerId, accountId, since, limit]);

/** When Jazz last warned this fan off a restricted topic, since a time (null: not warned). */
export const lastWarning = async (accountId: string, fanId: string, since: number): Promise<number | null> =>
  (await db.one<{ at: number | null }>("SELECT MAX(created_at) AS at FROM team_activity WHERE account_id = ? AND fan_id = ? AND action = 'fan.warned' AND created_at > ?", [accountId, fanId, since]))?.at ?? null;

/** Replies each member sent (approved_by on a sent outbox row) in the last 7 and 30 days, and how many chats are assigned to them. */
export async function performanceOf(ownerId: number, now: number): Promise<Map<number, { sent7: number; sent30: number; assigned: number }>> {
  const day = 24 * 60 * 60 * 1000;
  const sent = await db.all<{ user_id: number; sent7: number; sent30: number }>(
    "SELECT approved_by AS user_id, SUM(CASE WHEN updated_at >= ? THEN 1 ELSE 0 END) AS sent7, COUNT(*) AS sent30 FROM outbox WHERE status = 'sent' AND updated_at >= ? AND approved_by IN (SELECT user_id FROM team_members WHERE owner_id = ?) GROUP BY approved_by",
    [now - 7 * day, now - 30 * day, ownerId],
  );
  const assigned = await db.all<{ user_id: number; n: number }>(
    "SELECT assigned_user_id AS user_id, COUNT(*) AS n FROM fans WHERE assigned_user_id IN (SELECT user_id FROM team_members WHERE owner_id = ?) GROUP BY assigned_user_id",
    [ownerId],
  );
  const out = new Map<number, { sent7: number; sent30: number; assigned: number }>();
  for (const r of sent) out.set(r.user_id, { sent7: Number(r.sent7), sent30: Number(r.sent30), assigned: 0 });
  for (const r of assigned) out.set(r.user_id, { sent7: out.get(r.user_id)?.sent7 ?? 0, sent30: out.get(r.user_id)?.sent30 ?? 0, assigned: Number(r.n) });
  return out;
}

export const userLabel = async (userId: number): Promise<string> => (await db.one<{ l: string }>("SELECT COALESCE(NULLIF(name, ''), email) AS l FROM users WHERE id = ?", [userId]))?.l ?? `user ${userId}`;

// ---- what a member holds when they leave: their chats and their place in chatter groups
/** How many chats are assigned to this member, on the owner's accounts. */
export async function chatsHeldBy(ownerId: number, userId: number): Promise<number> {
  const row = await db.one<{ n: number }>("SELECT COUNT(*) AS n FROM fans WHERE assigned_user_id = ? AND account_id IN (SELECT account_id FROM accounts WHERE user_id = ?)", [userId, ownerId]);
  return Number(row?.n ?? 0);
}

/** Move one member's chats to another member, or back to the queue with null. Returns how many moved. */
export async function moveChats(ownerId: number, userId: number, toUserId: number | null, byUserId: number): Promise<number> {
  const now = Date.now();
  await db.run(
    "INSERT INTO assignment_events (account_id, fan_id, from_user_id, to_user_id, by_user_id, at) SELECT account_id, fan_id, assigned_user_id, ?::integer, ?::integer, ?::bigint FROM fans WHERE assigned_user_id = ? AND account_id IN (SELECT account_id FROM accounts WHERE user_id = ?)",
    [toUserId, byUserId, now, userId, ownerId],
  );
  return db.run(
    "UPDATE fans SET assigned_user_id = ?, assigned_by_user_id = ?, assigned_at = ? WHERE assigned_user_id = ? AND account_id IN (SELECT account_id FROM accounts WHERE user_id = ?)",
    [toUserId, toUserId === null ? null : byUserId, toUserId === null ? null : now, userId, ownerId],
  );
}

/**
 * Take the leaving member's chats off them (to another member, or back to the queue with `toUserId` null) and out of every chatter group and weight list.
 * Returns how many chats moved.
 */
export async function releaseMemberWork(ownerId: number, userId: number, toUserId: number | null, byUserId: number): Promise<number> {
  const moved = await moveChats(ownerId, userId, toUserId, byUserId);
  await db.run("DELETE FROM team_group_members WHERE user_id = ? AND group_id IN (SELECT id FROM team_groups WHERE owner_id = ?)", [userId, ownerId]);
  for (const g of await groupsOf(ownerId)) {
    if (g.weights?.some((w) => w.userId === userId)) await setGroupWeights(ownerId, g.id, g.weights.filter((w) => w.userId !== userId));
  }
  return moved;
}

// ---- time off
export type LeaveRow = { id: number; owner_id: number; user_id: number; starts_at: number; ends_at: number; reason: string; status: "pending" | "approved" | "declined" | "cancelled"; decided_by: number | null; note: string | null; created_at: number; name: string };

const LEAVE_SELECT = "SELECT l.id, l.owner_id, l.user_id, l.starts_at, l.ends_at, l.reason, l.status, l.decided_by, l.note, l.created_at, COALESCE(NULLIF(m.display_name, ''), NULLIF(u.name, ''), u.email) AS name FROM team_leave l JOIN users u ON u.id = l.user_id LEFT JOIN team_members m ON m.user_id = l.user_id AND m.owner_id = l.owner_id";

export async function insertLeave(ownerId: number, userId: number, startsAt: number, endsAt: number, reason: string, approvedBy: number | null): Promise<number> {
  const row = await db.one<{ id: number }>(
    "INSERT INTO team_leave (owner_id, user_id, starts_at, ends_at, reason, status, decided_by, decided_at, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id",
    [ownerId, userId, startsAt, endsAt, reason, approvedBy === null ? "pending" : "approved", approvedBy, approvedBy === null ? null : Date.now(), Date.now()],
  );
  return row!.id;
}

export const getLeave = (ownerId: number, id: number) => db.one<LeaveRow>(`${LEAVE_SELECT} WHERE l.id = ? AND l.owner_id = ?`, [id, ownerId]);

/** Leaves that are not over yet, plus the last 30 days (so a decision can still be seen). */
export const leavesOf = (ownerId: number, since: number) => db.all<LeaveRow>(`${LEAVE_SELECT} WHERE l.owner_id = ? AND l.ends_at > ? ORDER BY l.starts_at, l.id`, [ownerId, since]);

export async function setLeaveStatus(ownerId: number, id: number, status: "approved" | "declined" | "cancelled", decidedBy: number, note: string | null): Promise<boolean> {
  return (await db.run("UPDATE team_leave SET status = ?, decided_by = ?, decided_at = ?, note = ? WHERE id = ? AND owner_id = ?", [status, decidedBy, Date.now(), note, id, ownerId])) > 0;
}

/** Members who are away at this moment (an approved leave covers it). */
export async function awayUserIds(ownerId: number, now: number): Promise<Set<number>> {
  const rows = await db.all<{ user_id: number }>("SELECT DISTINCT user_id FROM team_leave WHERE owner_id = ? AND status = 'approved' AND starts_at <= ? AND ends_at > ?", [ownerId, now, now]);
  return new Set(rows.map((r) => r.user_id));
}

/** The member's browser has the app on screen (`active`: with the mouse or keyboard in use). Changes nothing for someone who is in no team. */
export const markSeen = (userId: number, active: boolean, now: number) =>
  db.run(`UPDATE team_members SET seen_at = ?${active ? ", active_at = ?" : ""} WHERE user_id = ? AND removed_at IS NULL`, active ? [now, now, userId] : [now, userId]);
export const seenTimes = (ownerId: number) =>
  db.all<{ user_id: number; seen_at: number | null; active_at: number | null }>("SELECT user_id, seen_at, active_at FROM team_members WHERE owner_id = ? AND status = 'active' AND removed_at IS NULL", [ownerId]);

/** This member's own leaves (not declined or cancelled) that overlap the period: a new request may not double up. */
export async function ownLeaveOverlap(ownerId: number, userId: number, startsAt: number, endsAt: number): Promise<number> {
  const row = await db.one<{ n: number }>("SELECT COUNT(*) AS n FROM team_leave WHERE owner_id = ? AND user_id = ? AND status IN ('pending', 'approved') AND starts_at < ? AND ends_at > ?", [ownerId, userId, endsAt, startsAt]);
  return Number(row?.n ?? 0);
}

// ---- reply target and alerts for chats that wait too long
const DEFAULT_REPLY_MINUTES = 10;
export async function replyMinutesOf(ownerId: number): Promise<number> {
  return (await db.one<{ m: number }>("SELECT reply_minutes AS m FROM team_settings WHERE owner_id = ?", [ownerId]))?.m ?? DEFAULT_REPLY_MINUTES;
}
export async function setReplyMinutes(ownerId: number, minutes: number): Promise<void> {
  await db.run("INSERT INTO team_settings (owner_id, reply_minutes) VALUES (?, ?) ON CONFLICT (owner_id) DO UPDATE SET reply_minutes = excluded.reply_minutes", [ownerId, minutes]);
}

export type AlertRow = { id: number; user_id: number; account_id: string; fan_id: string; level: number; text: string; created_at: number; read_at: number | null; held_by_id: number | null; held_by: string | null };

/** Stores one alert for the person, unless they already got one for this wait. Returns whether it was new. */
export async function insertAlert(a: { ownerId: number; userId: number; accountId: string; fanId: string; since: number; level: number; text: string }): Promise<boolean> {
  return (await db.run("INSERT INTO team_alerts (owner_id, user_id, account_id, fan_id, since, level, text, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (user_id, account_id, fan_id, since) DO NOTHING", [a.ownerId, a.userId, a.accountId, a.fanId, a.since, a.level, a.text, Date.now()])) > 0;
}
/** The highest alert level already sent for each waiting chat of this owner (key: account|fan|since), so a wait is not worked out again every time. */
export async function alertLevelsSince(ownerId: number, since: number): Promise<Map<string, number>> {
  const rows = await db.all<{ account_id: string; fan_id: string; since: number; lvl: number }>("SELECT account_id, fan_id, since, MAX(level) AS lvl FROM team_alerts WHERE owner_id = ? AND since > ? AND level BETWEEN 1 AND 3 GROUP BY account_id, fan_id, since", [ownerId, since]);
  return new Map(rows.map((r) => [`${r.account_id}|${r.fan_id}|${Number(r.since)}`, Number(r.lvl)]));
}
/** A person's alerts, newest first, each with the chatter who holds the chat now (null: nobody does). */
export const alertsOf = (userId: number, limit: number) =>
  db.all<AlertRow>(
    `SELECT a.id, a.user_id, a.account_id, a.fan_id, a.level, a.text, a.created_at, a.read_at, f.assigned_user_id AS held_by_id, COALESCE(NULLIF(u.name, ''), u.email) AS held_by
     FROM team_alerts a LEFT JOIN fans f ON f.account_id = a.account_id AND f.fan_id = a.fan_id LEFT JOIN users u ON u.id = f.assigned_user_id
     WHERE a.user_id = ? ORDER BY a.created_at DESC, a.id DESC LIMIT ?`,
    [userId, limit],
  );
export async function unreadAlerts(userId: number): Promise<number> {
  return Number((await db.one<{ n: number }>("SELECT COUNT(*) AS n FROM team_alerts WHERE user_id = ? AND read_at IS NULL", [userId]))?.n ?? 0);
}
export async function markAlertsRead(userId: number): Promise<void> {
  await db.run("UPDATE team_alerts SET read_at = ? WHERE user_id = ? AND read_at IS NULL", [Date.now(), userId]);
}
export async function deleteOldAlerts(before: number): Promise<void> {
  await db.run("DELETE FROM team_alerts WHERE created_at < ?", [before]);
}

/** Active members with this role who may see the account (they hold All Creators Access or it is assigned to them), and are not away. */
export async function membersWithRole(ownerId: number, accountId: string, role: string, away: Set<number>): Promise<number[]> {
  const rows = await db.all<{ user_id: number; permissions: string }>("SELECT m.user_id, m.permissions FROM team_members m WHERE m.owner_id = ? AND m.status = 'active' AND m.removed_at IS NULL AND m.role = ?", [ownerId, role]);
  const assigned = new Set((await db.all<{ user_id: number }>("SELECT user_id FROM team_member_accounts WHERE account_id = ?", [accountId])).map((r) => r.user_id));
  return rows.filter((r) => !away.has(r.user_id) && (parsePermissions(r.permissions).includes("workspace.all_creators") || assigned.has(r.user_id))).map((r) => r.user_id);
}

/** Who holds this chat and since when the fan has waited (null: no such chat on this owner's accounts). */
export const fanHolder = (ownerId: number, accountId: string, fanId: string) =>
  db.one<{ assigned_user_id: number | null; since: number | null; who: string }>(
    "SELECT f.assigned_user_id, f.last_message_at AS since, COALESCE(NULLIF(f.nickname, ''), NULLIF(f.name, ''), f.username, f.fan_id) AS who FROM fans f JOIN accounts a ON a.account_id = f.account_id WHERE f.account_id = ? AND f.fan_id = ? AND a.user_id = ?",
    [accountId, fanId, ownerId],
  );
