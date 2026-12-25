// Accounts logic: the OFMAPI key, the accounts it exposes, webhook registration and verification, ownership checks.
import "server-only";
import { config } from "../../lib/config.ts";
import { decrypt, encrypt, hmacHex, randomToken, safeEqual, sha256 } from "../../lib/crypto.ts";
import { bus } from "../../lib/events.ts";
import { HttpError, must, type Ctx } from "../../lib/http.ts";
import { apiMessage, createOfmApi, type ImportHooks } from "../../lib/integrations/ofmapi.ts";
import { checkVeniceKey, clientFor, type VeniceClient } from "../../lib/integrations/venice.ts";
import { AI_MODELS, AI_NAME, defaultModel, serviceOfKey, serviceOfModel } from "../../config/ai.ts";
import { rateLimit } from "../auth/service.ts";
import { ROLE_RANK, TEAM_PERMISSIONS, isTeamPermission, presenceOf, takesChats, type Presence, type TeamPermission, type TeamRole, type TeamActivityItem, type TeamPerformanceRow, type EventSeverity, type TeamLeave, type TeamLeaves, type TeamAlerts, type TeamReplyTarget, type SendMode } from "./types.ts";
import { accountForMember, accessibleAccounts, accessibleAccount, countImportCalls, importBlock, tripImport, activateMember, addPendingMember, inviteOf, membershipOf, ownerOfInvite, saveInvite, accountsOfUser, deleteAccountsOfUser, deleteConnection, disableAi, getAccount, getConnection, getConnectionByToken, insertAccount, insertConnection, ownedAccount, setAccountAvatar, setOnlineWanted, setWebhookError, setWebhookRegistered, updateAccountProfile, updateConnectionKey, deleteAiKey, getAiKey, saveAiKey, ensureRoles, roleNamed, roleNamedCI, getRole, insertRole, renameRole, setRolePermissions, syncMembersOfRole, renameMembersRole, reassignMembersRole, deleteRole, getMemberRow, getRemovedMemberRow, setMemberRole, setMemberAccounts, updateMemberProfile, removeMember, restoreMember, replyMinutesOf, setReplyMinutes, fanHolder, insertAlert, alertsOf, unreadAlerts, markAlertsRead, membersWithRole, releaseMemberWork, moveChats, insertLeave, getLeave, leavesOf, setLeaveStatus, awayUserIds, seenTimes, ownLeaveOverlap, chatsHeldBy, setAutoPaused, clearAutoPaused, parsePermissions, addActivity, activityOf, escalationEvents, performanceOf, userLabel, membersOf, type Account, type TeamMember } from "./queries.ts";
import { defaultSettings } from "./schema.ts";

/** Events we ask OFMAPI to deliver. The inbox feature knows how to handle each of them. */
const WEBHOOK_EVENTS = ["messages.received", "messages.sent", "messages.ppv.unlocked", "tips.received", "users.typing", "accounts.session_expired", "posts.created", "stories.created", "posts.liked", "subscriptions.new", "subscriptions.renewed"];
const eventsFor = (online: boolean) => (online ? [...WEBHOOK_EVENTS, "users.online"] : WEBHOOK_EVENTS);

const ACCOUNT_ID = /^acct_[A-Za-z0-9_-]+$/;

/** The user's connection, or a 400 telling them to connect their OFMAPI key. */
export async function requireConnection(userId: number) {
  const conn = await getConnection(userId);
  if (!conn) throw new HttpError(400, "Connect your OFMAPI key first.");
  return conn;
}

/** The safe import's rules, by account: stop while paused or out of calls for the day, count every call, pause after a warning from OnlyFans. */
const importHooks: ImportHooks = {
  blocked: (accountId) => importBlock(accountId),
  counted: async (accountId, weight) => { await countImportCalls(accountId, weight); },
  warned: async (accountId, reason) => { await tripImport(accountId, reason); },
};
/** A client for the user's key; `"import"` gives the background import's slower, counted and stoppable one (chats, roster, spend). */
export const apiFor = async (userId: number, lane?: "import") => {
  const conn = await requireConnection(userId);
  return createOfmApi(decrypt(conn.key_enc), lane === "import" ? importHooks : undefined);
};

/** Validate the key with OFMAPI, store it encrypted, and import the connected accounts. */
export async function saveApiKey(userId: number, apiKey: string) {
  const key = typeof apiKey === "string" ? apiKey.trim() : "";
  if (/\s/.test(key)) throw new HttpError(400, "The key has a space or line break inside it. Paste only the key, nothing else.");
  if (/[^\x21-\x7e]/.test(key)) throw new HttpError(400, "The key has a character that is not plain text (for example a curly quote). Copy it again.");
  if (key.length < 20 || key.length > 200) throw new HttpError(400, `That is ${key.length} characters; an OFMAPI key is 20-200. It may be cut off or empty.`);

  if (await membershipOf(userId)) throw new HttpError(400, "You joined a team, so you work on the owner's accounts and cannot add a key.");
  let check;
  try {
    check = await createOfmApi(key).listAccounts(); // the key check and the account list are the same call
  } catch {
    throw new HttpError(502, "Could not reach OFMAPI. Try again in a moment.");
  }
  if (!check.ok) {
    throw new HttpError(400, check.status === 401 || check.status === 403 ? "OFMAPI rejected this key." : `OFMAPI error: ${apiMessage(check)}`);
  }

  const existing = await getConnection(userId);
  if (existing) {
    // The old key's webhook belongs to the old key: remove it (best effort) so it does not keep delivering.
    // An old key that cannot be unlocked any more (APP_SECRET changed) has nothing to remove: the new key still goes in.
    if (existing.webhook_id) await Promise.resolve().then(() => createOfmApi(decrypt(existing.key_enc)).deleteWebhook(existing.webhook_id!)).catch(() => {});
    await updateConnectionKey(userId, { keyEnc: encrypt(key), last4: key.slice(-4), teamName: null, teamSlug: null, credits: null, webhookId: null });
  } else {
    await insertConnection(userId, {
      keyEnc: encrypt(key),
      last4: key.slice(-4),
      teamName: null,
      teamSlug: null,
      credits: null,
      webhookToken: randomToken(24),
      webhookSecretEnc: encrypt(randomToken(32)),
    });
  }
  return importAccounts(userId);
}

/** Pull the account list from OFMAPI. An account already owned by another user is never taken over. */
export async function importAccounts(userId: number) {
  const r = await (await apiFor(userId)).listAccounts();
  if (!r.ok) throw new HttpError(502, `OFMAPI error: ${apiMessage(r)}`);
  const list: any[] = Array.isArray(r.body) ? r.body : Array.isArray(r.body?.data) ? r.body.data : [];
  const out = { imported: 0, updated: 0, conflicts: [] as string[] };
  for (const a of list) {
    const id = typeof a?.id === "string" && ACCOUNT_ID.test(a.id) ? a.id : null;
    if (!id || !a.ofUsername) continue; // an account whose OnlyFans login failed has no username: nothing to import yet
    const username: string | null = a.ofUsername ?? null;
    const display: string | null = a.displayName ?? null;
    const existing = await getAccount(id);
    if (existing && existing.user_id !== userId) {
      out.conflicts.push(username ?? id);
    } else if (existing) {
      await updateAccountProfile(id, username, display);
      out.updated++;
    } else {
      await insertAccount(id, userId, username, display, JSON.stringify(defaultSettings(display || username || "the creator")));
      out.imported++;
    }
    if (typeof a.avatarUrl === "string") await setAccountAvatar(id, a.avatarUrl);
  }
  return out;
}

export function webhookUrl(token: string): string | null {
  return config.publicUrl ? `${config.publicUrl}/api/webhooks/ofmapi/${token}` : null;
}

/** Create the user's webhook in OFMAPI, pointing at this server (an existing one is replaced, which also gives a fresh signing secret). */
export async function registerWebhook(userId: number) {
  const conn = await requireConnection(userId);
  const url = webhookUrl(conn.webhook_token);
  if (!url || !url.startsWith("https://")) {
    throw new HttpError(400, "This server has no public HTTPS address (PUBLIC_URL). Set it, or use a tunnel such as cloudflared.");
  }
  const accountIds = (await accountsOfUser(userId)).map((a) => a.account_id);
  if (!accountIds.length) throw new HttpError(400, "No accounts are connected in OFMAPI yet.");

  const api = await apiFor(userId);
  if (conn.webhook_id) await api.deleteWebhook(conn.webhook_id).catch(() => {});
  const r = await api.createWebhook({ url, events: eventsFor(conn.online_events), accountFilter: accountIds, description: "Fan Desk" });
  if (!r.ok) {
    const msg = apiMessage(r);
    await setWebhookError(userId, msg);
    throw new HttpError(400, `OFMAPI refused the webhook: ${msg}`);
  }
  const id: string | null = r.body?.id ?? null;
  const secret: string | null = r.body?.secret ?? null;
  if (!id || !secret) throw new HttpError(502, "OFMAPI did not return a webhook id and secret.");
  await setWebhookRegistered(userId, id, encrypt(secret));
  return { webhookId: id };
}

/**
 * Starts or stops "a fan came online" on the owner's webhook. It arrives once per visit of every fan, so it is only asked for while an account bumps fans or has a script that starts on it.
 * This also brings a webhook registered by an older version up to today's list of events. Without a webhook the wish is kept for when one is registered.
 */
export async function setOnlineEvents(userId: number, on: boolean): Promise<void> {
  const conn = await requireConnection(userId);
  if (conn.webhook_id) {
    const r = await (await apiFor(userId)).updateWebhook(conn.webhook_id, { events: eventsFor(on) });
    if (!r.ok) throw new HttpError(502, `OFMAPI did not change the webhook (${apiMessage(r)}). Register it again on the Connection page, then try once more.`);
  }
  await setOnlineWanted(userId, on);
}

export async function disconnect(userId: number): Promise<void> {
  const conn = await getConnection(userId);
  if (!conn) return;
  if (conn.webhook_id) {
    try {
      await (await apiFor(userId)).deleteWebhook(conn.webhook_id); // best effort
    } catch {
      /* ignore */
    }
  }
  const ids = (await accountsOfUser(userId)).map((a) => a.account_id);
  for (const id of ids) await disableAi(id);
  await bus.emit("connection:removed", ids); // the inbox and the assistant delete these accounts' chats, queued sends and usage
  await deleteAccountsOfUser(userId);
  await deleteConnection(userId);
}

const SIGNATURE_TOLERANCE_S = 300; // a delivery signed longer ago than this is refused (replay protection)

/**
 * Check a webhook call from OFMAPI: the token in the URL picks the user, the signature proves it is OFMAPI.
 * Header `X-OFMAPI-Signature: t=<unix seconds>,v1=<hex>`; v1 = HMAC-SHA256 of "<t>.<raw body>" with the whole `whsec_...` secret.
 */
export async function verifyWebhook(token: string, body: string, signature: string | undefined): Promise<{ userId: number } | { status: 404 | 401 }> {
  const conn = await getConnectionByToken(token);
  if (!conn) return { status: 404 };
  const t = /(?:^|,)t=(\d+)/.exec(signature ?? "")?.[1];
  const v1 = /(?:^|,)v1=([0-9a-f]+)/.exec(signature ?? "")?.[1];
  if (!t || !v1 || Math.abs(Date.now() / 1000 - Number(t)) > SIGNATURE_TOLERANCE_S) return { status: 401 };
  if (!safeEqual(v1, hmacHex(decrypt(conn.webhook_secret_enc), `${t}.${body}`))) return { status: 401 };
  return { userId: conn.user_id };
}

// ---- teams: an owner invites chatters; a chatter sees only the accounts the owner assigned
const INVITE_SHAPE = /^[A-Za-z0-9_-]{43}$/;

/** The owner's invite code (made on first use). `rotate` replaces it, so the old link stops working. */
export async function teamInvite(ownerId: number, rotate = false): Promise<string> {
  await requireConnection(ownerId);
  const existing = await inviteOf(ownerId);
  if (existing && !rotate) return decrypt(existing.token_enc);
  const token = randomToken(32);
  await saveInvite(ownerId, sha256(token), encrypt(token));
  if (rotate) await logTeam(ownerId, ownerId, "invite.rotated", "Invite link replaced");
  return token;
}

/** A user asks to join an owner's team with the invite code. They wait until the owner approves. */
export async function joinTeam(userId: number, token: string): Promise<void> {
  await rateLimit(`join:${userId}`, 10, 15 * 60 * 1000, "Too many tries. Wait a few minutes.");
  if (await getConnection(userId)) throw new HttpError(400, "You have your own OFMAPI key, so you cannot join a team.");
  if (await membershipOf(userId)) throw new HttpError(409, "You already asked to join a team.");
  const ownerId = INVITE_SHAPE.test(token.trim()) ? await ownerOfInvite(sha256(token.trim())) : undefined;
  if (!ownerId) throw new HttpError(404, "That invite code is not valid. Ask for a new one.");
  await addPendingMember(userId, ownerId);
  await logTeam(ownerId, userId, "member.requested", `${await userLabel(userId)} asked to join`);
}

const PERMISSION_ORDER = (list: readonly TeamPermission[]): TeamPermission[] => TEAM_PERMISSIONS.filter((p) => list.includes(p));

/** Validate and order a permission list. Unknown keys are ignored (keeps older saved rows usable). Replying, notes and approving need to see the chat, so they bring `inbox.view` with them; seeing a chat gives none of them. */
function normalizePermissions(raw: readonly string[]): TeamPermission[] {
  const chosen = new Set<TeamPermission>();
  for (const p of raw) {
    if (isTeamPermission(p)) chosen.add(p);
  }
  if (chosen.has("inbox.reply") || chosen.has("inbox.notes") || chosen.has("outbox.approve") || chosen.has("inbox.take_over")) chosen.add("inbox.view");
  return PERMISSION_ORDER([...chosen]);
}

const roleNameOf = (role: string): string => {
  const name = role.trim();
  if (!name || name.length > 40) throw new HttpError(400, "Give the role a name (up to 40 characters).");
  return name;
};

async function ownAccounts(ownerId: number, accountIds: string[]): Promise<string[]> {
  const mine = new Set((await accountsOfUser(ownerId)).map((a) => a.account_id));
  if (accountIds.some((id) => !mine.has(id))) throw new HttpError(400, "Pick only your own accounts.");
  return [...new Set(accountIds)];
}

type Actor = { owner: boolean; perms: readonly TeamPermission[]; role: string };
const outranks = (actorRole: string, targetRole: string): boolean => (ROLE_RANK[actorRole] ?? 0) > (ROLE_RANK[targetRole] ?? Infinity);

async function actorPerms(actorId: number, ownerId: number): Promise<Actor> {
  if (actorId === ownerId) return { owner: true, perms: TEAM_PERMISSIONS, role: "Owner" };
  const m = await membershipOf(actorId);
  if (!m || m.status !== "active" || m.owner_id !== ownerId) throw new HttpError(403, "You do not have permission for that.");
  return { owner: false, perms: parsePermissions(m.permissions), role: m.role };
}
function assertHas(actor: { owner: boolean; perms: readonly TeamPermission[] }, permission: TeamPermission | readonly TeamPermission[]) {
  const wanted = (Array.isArray(permission) ? permission : [permission]) as readonly TeamPermission[];
  if (!actor.owner && !wanted.some((p) => actor.perms.includes(p))) throw new HttpError(403, "You do not have permission for that.");
}
function assertNoEscalation(actor: { owner: boolean; perms: readonly TeamPermission[] }, targetPerms: readonly TeamPermission[]) {
  if (actor.owner) return;
  if (targetPerms.some((p) => !actor.perms.includes(p))) throw new HttpError(403, "You do not have permission for that.");
}
async function assertCanTouchMember(actor: Actor, ownerId: number, userId: number, existing?: { role: string; permissions: string }) {
  if (actor.owner) return;
  const row = existing ?? (await getMemberRow(ownerId, userId));
  if (!row) return;
  const [mine, theirs] = [ROLE_RANK[actor.role], ROLE_RANK[row.role]];
  if (mine !== undefined && theirs !== undefined) { // two built-in roles: only the ones below, whatever the permission lists say (peers cannot touch each other)
    if (mine > theirs) return;
    throw new HttpError(403, "You do not have permission for that.");
  }
  assertNoEscalation(actor, parsePermissions(row.permissions)); // a custom role on either side: nobody gets more than they hold
}

export async function approveMember(ownerId: number, userId: number, accountIds: string[], role = "Chatter", permissions?: string[], actorId = ownerId): Promise<void> {
  const actor = await actorPerms(actorId, ownerId);
  assertHas(actor, ["team.approve_remove_members", "team.assign_creators", "team.edit_member_settings"]);
  if (!actor.owner && actorId === userId) throw new HttpError(403, "You do not have permission for that.");
  const accounts = await ownAccounts(ownerId, accountIds);
  const name = roleNameOf(role);
  if (name === "Owner") throw new HttpError(400, "Owner is the creator of the account and cannot be given to a member.");
  await ensureRoles(ownerId);
  let ordered: TeamPermission[];
  const roleRow = await roleNamed(ownerId, name);
  if (permissions === undefined) {
    ordered = roleRow ? parsePermissions(roleRow.permissions) : [...TEAM_PERMISSIONS];
  } else {
    ordered = normalizePermissions(permissions);
  }
  if (!actor.owner) {
    if (permissions !== undefined) assertNoEscalation(actor, ordered);
    // assigning accounts requires assign_creators (or approve_remove_members during approval flow)
    if (!actor.perms.includes("team.assign_creators") && !actor.perms.includes("team.approve_remove_members")) throw new HttpError(403, "You do not have permission for that.");
    if (permissions === undefined && roleRow && !outranks(actor.role, name)) assertNoEscalation(actor, ordered); // the role's own permissions, handed to someone below the actor
  }
  // Every role a member has exists in the Role Permissions Table, including legacy custom names.
  if (!roleRow) {
    if (!actor.owner) { assertHas(actor, "team.roles_management"); assertNoEscalation(actor, ordered); }
    await insertRole(ownerId, name, ordered);
  }
  if (!(await activateMember(ownerId, userId, accounts, name, ordered))) throw new HttpError(404, "Not found");
  await logTeam(ownerId, actorId, "member.approved", `${await userLabel(userId)} approved as ${name}`);
}

/**
 * Remove a member: they move to Removed and lose access at once. Their chats go to `reassignTo` (an active member who may work chats) or,
 * with null, back to the queue; either way they leave every chatter group. Returns how many chats moved.
 */
export async function removeTeamMember(ownerId: number, userId: number, actorId = ownerId, reassignTo: number | null = null): Promise<number> {
  const actor = await actorPerms(actorId, ownerId);
  assertHas(actor, "team.approve_remove_members");
  if (!actor.owner && actorId === userId) throw new HttpError(403, "You do not have permission for that.");
  const existing = await getMemberRow(ownerId, userId);
  if (!existing) throw new HttpError(404, "Not found");
  await assertCanTouchMember(actor, ownerId, userId, existing);
  if (reassignTo !== null) {
    const m = reassignTo === userId ? undefined : await membershipOf(reassignTo);
    if (!m || m.status !== "active" || m.owner_id !== ownerId || !parsePermissions(m.permissions).includes("inbox.view")) throw new HttpError(400, "Pick an active member who works chats.");
  }
  await removeMember(ownerId, userId);
  const moved = await releaseMemberWork(ownerId, userId, reassignTo, actorId);
  await logTeam(ownerId, actorId, "member.removed", `${await userLabel(userId)} removed${moved ? `, ${moved} chat${moved === 1 ? "" : "s"} ${reassignTo === null ? "back in the queue" : `given to ${await userLabel(reassignTo)}`}` : ""}`, { severity: "important" });
  return moved;
}

/** What removing this member would move: shown in the dialog before they are removed. */
export async function memberWork(ownerId: number, userId: number, actorId = ownerId): Promise<{ chats: number }> {
  assertHas(await actorPerms(actorId, ownerId), "team.approve_remove_members");
  if (!(await getMemberRow(ownerId, userId))) throw new HttpError(404, "Not found");
  return { chats: await chatsHeldBy(ownerId, userId) };
}

export async function restoreTeamMember(ownerId: number, userId: number, actorId = ownerId): Promise<void> {
  const actor = await actorPerms(actorId, ownerId);
  assertHas(actor, "team.approve_remove_members");
  if (!actor.owner && actorId === userId) throw new HttpError(403, "You do not have permission for that.");
  const existing = await getRemovedMemberRow(ownerId, userId);
  if (!existing) throw new HttpError(404, "Not found");
  await assertCanTouchMember(actor, ownerId, userId, existing);
  if (!(await restoreMember(ownerId, userId))) throw new HttpError(404, "Not found");
  await logTeam(ownerId, actorId, "member.restored", `${await userLabel(userId)} restored`);
}

export type MemberPatch = {
  accountIds?: string[];
  role?: string;
  permissions?: string[];
  displayName?: string | null;
  tags?: string[];
  commissionPct?: number;
  hourlyRate?: number;
};

/** Change one team member: approve a pending request, or edit role, accounts, name, tags, commission and hourly rate. */
/** Pay is private: the viewer sees their own and that of the people they may manage; for anyone else it is null. */
export async function hidePay(viewerId: number, ownerId: number, members: TeamMember[]) {
  const actor = await actorPerms(viewerId, ownerId);
  return Promise.all(members.map(async (m) => {
    const seen = m.user_id === viewerId || (await assertCanTouchMember(actor, ownerId, m.user_id, { role: m.role, permissions: JSON.stringify(m.permissions) }).then(() => true, () => false));
    return seen ? m : { ...m, commission_pct: null, hourly_rate: null };
  }));
}

export async function patchMember(ownerId: number, userId: number, patch: MemberPatch, actorId = ownerId): Promise<void> {
  const actor = await actorPerms(actorId, ownerId);
  if (!actor.owner && actorId === userId) throw new HttpError(403, "You do not have permission for that.");
  const existing = await getMemberRow(ownerId, userId);
  if (!existing) throw new HttpError(404, "Not found");
  await assertCanTouchMember(actor, ownerId, userId, existing);
  const accounts = patch.accountIds !== undefined ? await ownAccounts(ownerId, patch.accountIds) : undefined;
  const profile = {
    ...(patch.displayName !== undefined ? { displayName: patch.displayName?.trim() ? patch.displayName.trim() : null } : {}),
    ...(patch.tags !== undefined ? { tags: [...new Set(patch.tags.map((t) => t.trim()).filter(Boolean))] } : {}),
    ...(patch.commissionPct !== undefined ? { commissionPct: patch.commissionPct } : {}),
    ...(patch.hourlyRate !== undefined ? { hourlyRate: patch.hourlyRate } : {}),
  };
  const saveProfile = async () => {
    if (!Object.keys(profile).length) return;
    await updateMemberProfile(ownerId, userId, profile);
    const pay = [
      patch.commissionPct !== undefined && patch.commissionPct !== existing.commission_pct && `commission ${existing.commission_pct}% to ${patch.commissionPct}%`,
      patch.hourlyRate !== undefined && patch.hourlyRate !== existing.hourly_rate && `hourly rate $${existing.hourly_rate} to $${patch.hourlyRate}`,
    ].filter(Boolean);
    if (pay.length) await logTeam(ownerId, actorId, "member.pay", `${await userLabel(userId)}: ${pay.join(", ")}`, { severity: "important" });
  };
  const needsProfile = patch.role !== undefined || patch.permissions !== undefined || patch.displayName !== undefined || patch.tags !== undefined || patch.commissionPct !== undefined || patch.hourlyRate !== undefined;
  if (accounts !== undefined) assertHas(actor, "team.assign_creators");
  if (needsProfile) assertHas(actor, existing.status === "pending" ? ["team.approve_remove_members", "team.edit_member_settings"] : "team.edit_member_settings");
  if (existing.status === "pending" && accounts !== undefined) {
    assertHas(actor, "team.approve_remove_members");
    if (!accounts.length) throw new HttpError(400, "Pick at least one account.");
    const name = roleNameOf(patch.role ?? (existing.role || "Chatter"));
    await approveMember(ownerId, userId, accounts, name, patch.permissions, actorId);
    await saveProfile();
    return;
  }
  if (patch.role !== undefined) {
    const name = roleNameOf(patch.role);
    if (name === "Owner") throw new HttpError(400, "Owner is the creator of the account and cannot be given to a member.");
    await ensureRoles(ownerId);
    let ordered: TeamPermission[];
    if (patch.permissions !== undefined) {
      ordered = normalizePermissions(patch.permissions);
    } else {
      const roleRow = await roleNamed(ownerId, name);
      if (!roleRow) throw new HttpError(400, "Pick a role from the Role Permissions Table.");
      ordered = parsePermissions(roleRow.permissions);
    }
    if (!(patch.permissions === undefined && outranks(actor.role, name))) assertNoEscalation(actor, ordered);
    await setMemberRole(ownerId, userId, name, ordered);
  } else if (patch.permissions !== undefined) {
    const ordered = normalizePermissions(patch.permissions);
    assertNoEscalation(actor, ordered);
    await setMemberRole(ownerId, userId, existing.role, ordered);
  }
  if (accounts !== undefined) await setMemberAccounts(userId, accounts);
  await saveProfile();
  const changed = [patch.role !== undefined && "role", patch.permissions !== undefined && "permissions", accounts !== undefined && "accounts", (patch.displayName !== undefined || patch.tags !== undefined) && "profile"].filter(Boolean);
  if (changed.length) await logTeam(ownerId, actorId, "member.updated", `${await userLabel(userId)}: ${changed.join(", ")} changed`);
}

// ---- workspace activity log (one line per team change) and chatter performance
/** A failed log write never blocks the change itself. */
async function logTeam(ownerId: number, actorId: number | null, action: string, detail: string, ev?: { accountId?: string; fanId?: string; severity?: EventSeverity }): Promise<void> {
  try { await addActivity(ownerId, actorId, action, detail, ev); } catch (err) { console.error("[team activity]", err); }
}

/** For higher features (inbox, assistant): record a chat event such as an escalation or an alert, with a severity the roles' notification levels read. */
export const recordEvent = logTeam;

/** Pay changes (`member.pay`) are listed only for the owner and for whoever made them. */
export async function teamActivity(ownerId: number, viewerId = ownerId): Promise<TeamActivityItem[]> {
  return (await activityOf(ownerId, viewerId, 100)).map((r) => ({ id: r.id, actor: r.actor, action: r.action, detail: r.detail, at: Number(r.created_at), severity: r.severity === "critical" || r.severity === "important" ? r.severity : "info", accountId: r.account_id, fanId: r.fan_id }));
}

/** A member's own numbers (any active member may read their own): replies sent in 7 and 30 days, and the chats they hold. */
export async function myPerformance(userId: number, now = Date.now()): Promise<{ sent7: number; sent30: number; assigned: number }> {
  const { ownerId, member } = await workspaceOf(userId);
  if (!member) return { sent7: 0, sent30: 0, assigned: 0 };
  return (await performanceOf(ownerId, now)).get(userId) ?? { sent7: 0, sent30: 0, assigned: 0 };
}

export async function teamPerformance(ownerId: number, now = Date.now()): Promise<TeamPerformanceRow[]> {
  const stats = await performanceOf(ownerId, now);
  return (await membersOf(ownerId))
    .filter((m) => m.status === "active")
    .map((m) => ({ userId: m.user_id, name: m.name ?? m.email, role: m.role, sent7: stats.get(m.user_id)?.sent7 ?? 0, sent30: stats.get(m.user_id)?.sent30 ?? 0, assigned: stats.get(m.user_id)?.assigned ?? 0 }));
}

// ---- time off: a member asks, a manager decides; an approved leave that covers now makes the member away
const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_LEAVE_MS = 60 * DAY_MS;
const LEAVE_MANAGERS = ["team.approve_remove_members", "team.edit_member_settings"] as const;
const dayOf = (t: number) => new Date(t).toISOString().slice(0, 10);

/** Whose team the caller is in: the owner of their team (an approved member), or themselves (the owner). A member still waiting for approval gets nothing. */
async function workspaceOf(userId: number): Promise<{ ownerId: number; member: boolean }> {
  const m = await membershipOf(userId);
  if (!m) return { ownerId: userId, member: false };
  if (m.status !== "active") throw new HttpError(403, "You do not have permission for that.");
  return { ownerId: m.owner_id, member: true };
}

function checkPeriod(startsAt: number, endsAt: number, now: number): void {
  if (!Number.isFinite(startsAt) || !Number.isFinite(endsAt)) throw new HttpError(400, "Pick the first and the last day.");
  if (endsAt <= startsAt) throw new HttpError(400, "The end must be after the start.", { endsAt: "The end must be after the start." });
  if (endsAt <= now) throw new HttpError(400, "That time is already over.", { endsAt: "That time is already over." });
  if (endsAt - startsAt > MAX_LEAVE_MS) throw new HttpError(400, "Time off can be up to 60 days at a time.", { endsAt: "Up to 60 days at a time." });
}

/** A member asks for time off. It waits for a manager. */
export async function requestLeave(userId: number, input: { startsAt: number; endsAt: number; reason?: string }, now = Date.now()): Promise<number> {
  const { ownerId, member } = await workspaceOf(userId);
  if (!member) throw new HttpError(400, "The owner does not need to ask for time off.");
  checkPeriod(input.startsAt, input.endsAt, now);
  if (await ownLeaveOverlap(ownerId, userId, input.startsAt, input.endsAt)) throw new HttpError(409, "You already have time off in that period.");
  const id = await insertLeave(ownerId, userId, input.startsAt, input.endsAt, (input.reason ?? "").trim().slice(0, 200), null);
  await logTeam(ownerId, userId, "leave.requested", `${await userLabel(userId)} asked for time off, ${dayOf(input.startsAt)} to ${dayOf(input.endsAt)}`);
  return id;
}

/** A manager marks a member away (approved at once, no request needed). */
export async function giveLeave(actorId: number, userId: number, input: { startsAt: number; endsAt: number; reason?: string }, now = Date.now()): Promise<number> {
  const { ownerId } = await workspaceOf(actorId);
  const actor = await actorPerms(actorId, ownerId);
  assertHas(actor, LEAVE_MANAGERS);
  if (!actor.owner && actorId === userId) throw new HttpError(403, "You do not have permission for that.");
  const target = await getMemberRow(ownerId, userId);
  if (!target || target.status !== "active") throw new HttpError(404, "Not found");
  await assertCanTouchMember(actor, ownerId, userId, target);
  checkPeriod(input.startsAt, input.endsAt, now);
  const id = await insertLeave(ownerId, userId, input.startsAt, input.endsAt, (input.reason ?? "").trim().slice(0, 200), actorId);
  await logTeam(ownerId, actorId, "leave.approved", `${await userLabel(userId)} marked away, ${dayOf(input.startsAt)} to ${dayOf(input.endsAt)}`);
  return id;
}

export type LeaveAction = { action: "approve" } | { action: "decline"; note: string } | { action: "cancel" } | { action: "move_chats"; to: number | null };

/** Approve, decline or cancel a leave, or hand the chats of someone who is away to another member (or back to the queue). */
export async function decideLeave(actorId: number, id: number, act: LeaveAction, now = Date.now()): Promise<void> {
  const { ownerId } = await workspaceOf(actorId);
  const leave = await getLeave(ownerId, id);
  if (!leave) throw new HttpError(404, "Not found");
  const actor = await actorPerms(actorId, ownerId);
  const label = await userLabel(leave.user_id);
  if (act.action === "cancel" && leave.user_id === actorId) {
    if (leave.status !== "pending" && leave.status !== "approved") throw new HttpError(409, "That time off is already closed.");
    await setLeaveStatus(ownerId, id, "cancelled", actorId, null);
    await logTeam(ownerId, actorId, "leave.cancelled", `${label} cancelled their time off`);
    return;
  }
  assertHas(actor, LEAVE_MANAGERS);
  if (!actor.owner && actorId === leave.user_id) throw new HttpError(403, "You do not have permission for that.");
  const target = await getMemberRow(ownerId, leave.user_id);
  if (!target) throw new HttpError(404, "Not found");
  await assertCanTouchMember(actor, ownerId, leave.user_id, target);
  switch (act.action) {
    case "approve":
    case "decline": {
      if (leave.status !== "pending") throw new HttpError(409, "That request was already decided.");
      if (act.action === "decline" && !act.note.trim()) throw new HttpError(400, "Say why it is declined.", { note: "Say why it is declined." });
      await setLeaveStatus(ownerId, id, act.action === "approve" ? "approved" : "declined", actorId, act.action === "decline" ? act.note.trim().slice(0, 200) : null);
      await logTeam(ownerId, actorId, `leave.${act.action === "approve" ? "approved" : "declined"}`, `${label}'s time off ${act.action === "approve" ? "approved" : "declined"}, ${dayOf(leave.starts_at)} to ${dayOf(leave.ends_at)}`);
      return;
    }
    case "cancel": {
      if (leave.status !== "pending" && leave.status !== "approved") throw new HttpError(409, "That time off is already closed.");
      await setLeaveStatus(ownerId, id, "cancelled", actorId, null);
      await logTeam(ownerId, actorId, "leave.cancelled", `${label}'s time off cancelled`);
      return;
    }
    case "move_chats": {
      if (!(await awayUserIds(ownerId, now)).has(leave.user_id)) throw new HttpError(400, "They are not away right now.");
      if (act.to !== null) {
        const m = act.to === leave.user_id ? undefined : await membershipOf(act.to);
        if (!m || m.status !== "active" || m.owner_id !== ownerId || !parsePermissions(m.permissions).includes("inbox.view") || (await awayUserIds(ownerId, now)).has(act.to)) throw new HttpError(400, "Pick a member who works chats and is not away.");
      }
      const moved = await moveChats(ownerId, leave.user_id, act.to, actorId);
      await logTeam(ownerId, actorId, "leave.chats_moved", `${label} is away: ${moved} chat${moved === 1 ? "" : "s"} ${act.to === null ? "back in the queue" : `given to ${await userLabel(act.to)}`}`, { severity: "important" });
    }
  }
}

/** The time-off screen: a member sees their own, a manager sees everyone's, with how many others are away on the same days. */
export async function listLeaves(viewerId: number, now = Date.now()): Promise<TeamLeaves> {
  const { ownerId } = await workspaceOf(viewerId);
  const actor = await actorPerms(viewerId, ownerId);
  const manager = actor.owner || LEAVE_MANAGERS.some((p) => actor.perms.includes(p));
  const all = await leavesOf(ownerId, now - 30 * DAY_MS);
  const rows = all.filter((r) => manager || r.user_id === viewerId);
  const away = await awayUserIds(ownerId, now);
  const members = await membersOf(ownerId);
  const items: TeamLeave[] = [];
  for (const r of rows) {
    const isAway = away.has(r.user_id) && r.status === "approved" && r.starts_at <= now && r.ends_at > now;
    items.push({
      id: r.id, userId: r.user_id, name: r.name, startsAt: Number(r.starts_at), endsAt: Number(r.ends_at), reason: r.reason, status: r.status, note: r.note, away: isAway,
      others: r.status === "pending" ? new Set(all.filter((o) => o.status === "approved" && o.user_id !== r.user_id && o.starts_at < r.ends_at && o.ends_at > r.starts_at).map((o) => o.user_id)).size : 0,
      chats: isAway && manager ? await chatsHeldBy(ownerId, r.user_id) : 0,
    });
  }
  const chatters = members.filter(takesChats).length;
  return { items, manager, chatters };
}

/** Members who are away right now: left out when chats are handed out. */
export const awayNow = (ownerId: number): Promise<Set<number>> => awayUserIds(ownerId, Date.now());

/** Who has the app open now, for the people who manage the team. */
export async function teamPresence(ownerId: number): Promise<Record<number, Presence>> {
  const now = Date.now();
  const [rows, away] = await Promise.all([seenTimes(ownerId), awayUserIds(ownerId, now)]);
  return Object.fromEntries(rows.map((r) => [r.user_id, presenceOf(r, away.has(r.user_id), now)]));
}

// ---- reply target and the alerts for a chat that waits too long
export async function replyTarget(userId: number): Promise<TeamReplyTarget> {
  const { ownerId } = await workspaceOf(userId);
  const actor = await actorPerms(userId, ownerId);
  return { minutes: await replyMinutesOf(ownerId), canEdit: actor.owner || actor.perms.includes("team.edit_member_settings") };
}

/** How long a chat may wait for a person before the Team Manager is told (then twice as long for the Supervisor, four times for the Owner). */
export async function setReplyTarget(userId: number, minutes: number): Promise<void> {
  const { ownerId } = await workspaceOf(userId);
  assertHas(await actorPerms(userId, ownerId), "team.edit_member_settings");
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 240) throw new HttpError(400, "Pick between 1 and 240 minutes.", { minutes: "Pick between 1 and 240 minutes." });
  await setReplyMinutes(ownerId, minutes);
  await logTeam(ownerId, userId, "team.reply_target", `Reply target set to ${minutes} minutes`);
}

/**
 * Who hears about a chat that has waited this long: level 1 the Team Managers who can see the account, level 2 the Supervisors, level 3 the Owner.
 * A rung with nobody on it (or everybody away) is skipped to the next one up, so the alert always reaches someone.
 */
export async function alertRecipients(ownerId: number, accountId: string, level: number): Promise<number[]> {
  const away = await awayUserIds(ownerId, Date.now());
  for (const role of ["Team Manager", "Supervisor"].slice(Math.max(0, level - 1), 2)) {
    const ids = await membersWithRole(ownerId, accountId, role, away);
    if (ids.length) return ids;
  }
  return [ownerId];
}

/** Stores the alert for these people (each once per wait). Returns how many were new. */
export async function addWaitAlerts(ownerId: number, userIds: number[], a: { accountId: string; fanId: string; since: number; level: number; text: string }): Promise<number> {
  let fresh = 0;
  for (const userId of userIds) if (await insertAlert({ ownerId, userId, ...a })) fresh++;
  return fresh;
}

/** "I need help with this chat": the Team Managers who can see the account are told (the next rung up when there are none). Returns how many were told. */
export async function askForHelp(userId: number, a: { ownerId: number; accountId: string; fanId: string; fanLabel: string; note: string }): Promise<number> {
  await rateLimit(`help:${userId}:${a.accountId}:${a.fanId}`, 3, 10 * 60 * 1000, "You already asked a few times. Wait a few minutes.");
  let who: number[] = [];
  for (let level = 1; level <= 3 && !who.length; level++) who = (await alertRecipients(a.ownerId, a.accountId, level)).filter((id) => id !== userId); // never the asker: the next rung up instead
  const note = a.note.trim().slice(0, 200);
  return addWaitAlerts(a.ownerId, who, { accountId: a.accountId, fanId: a.fanId, since: Date.now(), level: 0, text: `${await userLabel(userId)} needs help with ${a.fanLabel}${note ? `: ${note}` : "."}` });
}

/** A reminder for one person about a chat that waits: the automatic one for the chatter who holds it, or a nudge from the person above. Level 4. */
export const LEVEL_REMINDER = 4;
/** A note a chatter left for the Account Managers: they pick it up and teach Jazz. Level 5. */
const LEVEL_NOTE = 5;
/** A chat handed to a chatter, with what they need to pick it up without reading the whole history. Level 6. */
const LEVEL_HANDOFF = 6;

/**
 * "Nudge": the person above reminds the one below about a late chat. A Team Manager nudges the chatter who holds the chat, a Supervisor or the
 * Owner nudges the Team Managers who can see the account. Never sideways or upwards, and once in ten minutes per chat. Returns how many were told.
 */
export async function nudge(actorId: number, a: { accountId: string; fanId: string; to: "chatter" | "manager" }, now = Date.now()): Promise<number> {
  const { ownerId } = await workspaceOf(actorId);
  const actor = await actorPerms(actorId, ownerId);
  const chat = await fanHolder(ownerId, a.accountId, a.fanId);
  if (!chat) throw new HttpError(404, "Not found");
  const away = await awayUserIds(ownerId, now);
  let who: number[];
  let below: string;
  if (a.to === "chatter") {
    below = "Chatter";
    if (!chat.assigned_user_id) throw new HttpError(409, "Nobody holds this chat. Give it to a chatter instead.");
    if (away.has(chat.assigned_user_id)) throw new HttpError(409, "That chatter is away. Give the chat to someone who is working.");
    who = [chat.assigned_user_id];
  } else {
    below = "Team Manager";
    who = await membersWithRole(ownerId, a.accountId, "Team Manager", away);
    if (!who.length) throw new HttpError(409, "There is no Team Manager to nudge. Give the chat to a chatter yourself.");
  }
  if (!actor.owner && !((ROLE_RANK[actor.role] ?? 0) > ROLE_RANK[below]!)) throw new HttpError(403, "You do not have permission for that."); // only the one above nudges the one below
  assertHas(actor, a.to === "chatter" ? "team.assign_creators" : "team.approve_remove_members");
  who = who.filter((id) => id !== actorId);
  if (!who.length) throw new HttpError(409, "There is nobody else to nudge.");
  await rateLimit(`nudge:${a.accountId}:${a.fanId}`, 1, 10 * 60 * 1000, "Already nudged. Give it ten minutes, or hand the chat to someone else.");
  const mins = chat.since ? Math.max(1, Math.round((now - Number(chat.since)) / 60_000)) : 0;
  return addWaitAlerts(ownerId, who, { accountId: a.accountId, fanId: a.fanId, since: now, level: LEVEL_REMINDER, text: `${await userLabel(actorId)} asks you to deal with ${chat.who}${mins ? ` (waiting ${mins} minutes)` : ""}.` });
}

/** A chatter's note about a fan, passed on to the Account Managers who see the account (never the one who wrote it, nor anyone away). Returns how many were told. */
/** Tells the chatter a chat was just given to them: who gave it, the fan, why it needed a person, and his last words. Returns how many were told (0 when the chatter gave it to themselves). */
export async function handOffChat(actorId: number, chatterId: number, a: { ownerId: number; accountId: string; fanId: string; summary: string }, now = Date.now()): Promise<number> {
  if (chatterId === actorId) return 0;
  return addWaitAlerts(a.ownerId, [chatterId], { accountId: a.accountId, fanId: a.fanId, since: now, level: LEVEL_HANDOFF, text: `${await userLabel(actorId)} gave you ${a.summary}`.slice(0, 600) });
}

/** Why Jazz (or a tip, or a big spender) sent chats to a person on this account in the last 30 days, the same reason counted together, most common first: what an Account Manager teaches Jazz next. */
export async function escalationReasons(ownerId: number, accountId: string, now = Date.now()): Promise<{ reason: string; count: number; lastAt: number }[]> {
  const byReason = new Map<string, { reason: string; count: number; lastAt: number }>();
  for (const e of await escalationEvents(ownerId, accountId, now - 30 * 24 * 60 * 60 * 1000, 1000)) {
    const cut = e.detail.indexOf(": ");
    const reason = (cut < 0 ? e.detail : e.detail.slice(cut + 2)).replace(/\s+/g, " ").trim().replace(/\.$/, "");
    const key = reason.toLowerCase().replace(/\s+/g, " ");
    const seen = byReason.get(key);
    if (seen) seen.count++;
    else byReason.set(key, { reason, count: 1, lastAt: Number(e.created_at) });
  }
  return [...byReason.values()].sort((a, b) => b.count - a.count || b.lastAt - a.lastAt).slice(0, 8);
}

export async function noteForAccountManagers(userId: number, a: { ownerId: number; accountId: string; fanId: string; fanLabel: string; note: string }, now = Date.now()): Promise<number> {
  const away = await awayUserIds(a.ownerId, now);
  const who = (await membersWithRole(a.ownerId, a.accountId, "Account Manager", away)).filter((id) => id !== userId);
  if (!who.length) return 0;
  return addWaitAlerts(a.ownerId, who, { accountId: a.accountId, fanId: a.fanId, since: now, level: LEVEL_NOTE, text: `${await userLabel(userId)} noted about ${a.fanLabel}: ${a.note.slice(0, 160)}` });
}

export async function myAlerts(userId: number): Promise<TeamAlerts> {
  const rows = await alertsOf(userId, 50);
  const names = new Map<string, string>();
  for (const id of new Set(rows.map((r) => r.account_id))) { const a = await getAccount(id); names.set(id, a?.display_name || a?.username || "account"); }
  return { items: rows.map((r) => ({ id: r.id, accountId: r.account_id, accountName: names.get(r.account_id) ?? "", fanId: r.fan_id, level: r.level, text: r.text, at: Number(r.created_at), read: r.read_at !== null, heldBy: r.held_by, heldById: r.held_by_id })), unread: await unreadAlerts(userId) };
}
export const readMyAlerts = (userId: number) => markAlertsRead(userId);

// ---- auto-send: who may start it, and the pause: the kill switch (a person) and the circuit breaker (the system) both land here
/** Something can go out on this account without a person approving it: replies or bumps are on auto-send. */
export const sendsAlone = (a: Account): boolean => a.send_mode === "auto" || a.bump_mode === "auto";

type Sending = { on: boolean; mode: SendMode };
/** Auto-send is its own permission (Supervisor and Owner by default). It is asked for when messages start to go out that nobody approves: auto-send is chosen, or its switch is turned on while auto-send is chosen. */
export async function assertMayStartAuto(userId: number, was: Sending, is: Sending): Promise<void> {
  if (is.mode === "auto" && (was.mode !== "auto" || (is.on && !was.on))) await requirePermission(userId, "izzy.enable_auto", "You do not have permission to start auto-send. Choose Draft, or ask a Supervisor or the owner.");
}

/** Stop Jazz from sending anything by itself on this account. `byUserId` null = the system did it. Returns false if it was already paused. */
export async function pauseAuto(accountId: string, reason: string, byUserId: number | null): Promise<boolean> {
  const account = await getAccount(accountId);
  if (!account || !(await setAutoPaused(accountId, reason, byUserId))) return false;
  await logTeam(account.user_id, byUserId, "auto.paused", reason, { accountId, severity: byUserId === null ? "critical" : "important" });
  return true;
}

export async function resumeAuto(accountId: string, byUserId: number): Promise<boolean> {
  const account = await getAccount(accountId);
  if (!account || !(await clearAutoPaused(accountId))) return false;
  await logTeam(account.user_id, byUserId, "auto.resumed", "Auto-send resumed", { accountId, severity: "important" });
  return true;
}

// ---- role definitions (the Role Permissions Table)
export async function createTeamRole(ownerId: number, input: { name: string; permissions?: string[] }, actorId = ownerId): Promise<TeamRole> {
  const actor = await actorPerms(actorId, ownerId);
  assertHas(actor, "team.roles_management");
  await requireConnection(ownerId);
  await ensureRoles(ownerId);
  const name = roleNameOf(input.name);
  if (name === "Owner") throw new HttpError(400, "Owner is the creator of the account and cannot be given to a member.");
  if (await roleNamedCI(ownerId, name)) throw new HttpError(409, "A role with that name already exists.");
  const permissions = normalizePermissions(input.permissions ?? ["inbox.view"]);
  assertNoEscalation(actor, permissions);
  const created = await insertRole(ownerId, name, permissions);
  await logTeam(ownerId, actorId, "role.created", `Role ${name} created`);
  return created;
}

export async function updateTeamRole(ownerId: number, roleId: number, patch: { name?: string; permissions?: string[] }, actorId = ownerId): Promise<TeamRole> {
  const actor = await actorPerms(actorId, ownerId);
  assertHas(actor, "team.roles_management");
  await requireConnection(ownerId);
  const role = await getRole(ownerId, roleId);
  if (!role) throw new HttpError(404, "Not found");
  const currentPerms = parsePermissions(role.permissions);
  if (!actor.owner) assertNoEscalation(actor, currentPerms);
  if (role.builtin && role.name === "Owner" && (patch.permissions !== undefined || (patch.name !== undefined && patch.name.trim() !== role.name))) {
    throw new HttpError(400, "The Owner role always has every permission.");
  }
  let nextName = role.name;
  if (patch.name !== undefined) {
    const name = roleNameOf(patch.name);
    if (name !== role.name) {
      const clash = await roleNamedCI(ownerId, name);
      if (clash && clash.id !== role.id) throw new HttpError(409, "A role with that name already exists.");
      nextName = name;
    }
  }
  const nextPermissions = patch.permissions !== undefined ? normalizePermissions(patch.permissions) : parsePermissions(role.permissions);
  assertNoEscalation(actor, nextPermissions);
  if (nextName !== role.name) {
    await renameRole(ownerId, roleId, nextName);
    await renameMembersRole(ownerId, role.name, nextName);
  }
  if (patch.permissions !== undefined) {
    await setRolePermissions(ownerId, roleId, nextPermissions);
    await syncMembersOfRole(ownerId, nextName, nextPermissions);
  }
  const before = parsePermissions(role.permissions);
  const changes = [
    nextName !== role.name && `renamed from ${role.name}`,
    ...nextPermissions.filter((p) => !before.includes(p)).map((p) => `+${p}`),
    ...before.filter((p) => !nextPermissions.includes(p)).map((p) => `-${p}`),
  ].filter(Boolean);
  if (changes.length) await logTeam(ownerId, actorId, "role.updated", `Role ${nextName}: ${changes.join(", ")}`);
  return { id: roleId, name: nextName, permissions: nextPermissions, builtin: role.builtin };
}

export async function deleteTeamRole(ownerId: number, roleId: number, actorId = ownerId): Promise<void> {
  const actor = await actorPerms(actorId, ownerId);
  assertHas(actor, "team.roles_management");
  await requireConnection(ownerId);
  const role = await getRole(ownerId, roleId);
  if (!role) throw new HttpError(404, "Not found");
  if (role.builtin) throw new HttpError(400, "Built-in roles cannot be deleted.");
  if (!actor.owner) assertNoEscalation(actor, parsePermissions(role.permissions));
  await ensureRoles(ownerId);
  const chatter = await roleNamed(ownerId, "Chatter");
  const perms = chatter ? parsePermissions(chatter.permissions) : [...TEAM_PERMISSIONS];
  await reassignMembersRole(ownerId, role.name, "Chatter", perms);
  await deleteRole(ownerId, roleId);
  await logTeam(ownerId, actorId, "role.deleted", `Role ${role.name} deleted`, { severity: "important" });
}

// ---- ownership check used by every account endpoint
/** The account named in the URL (`/api/accounts/[accountId]/...`), only if it belongs to the logged-in user. */
async function requireAccount(ctx: Ctx) {
  const id = ctx.params.accountId ?? "";
  if (!ACCOUNT_ID.test(id)) throw new HttpError(404, "Not found");
  return must(await ownedAccount(ctx.user.id, id));
}

/** Resolve the workspace owner for this action. Owners pass as themselves; active members must hold any of the named permissions. */
/** Does this person hold the permission? (The owner, who has no membership, holds everything.) */
async function mayDo(userId: number, permission: TeamPermission): Promise<boolean> {
  const m = await membershipOf(userId);
  if (!m) return true;
  return m.status === "active" && parsePermissions(m.permissions).includes(permission);
}

/** A chatter works only the chats given to them: their user id when that limit applies, null for everyone else. */
export async function ownChatsOnly(userId: number): Promise<number | null> {
  const m = await membershipOf(userId);
  if (m?.status !== "active") return null; // the owner; a pending member is refused by requireAccountAccess
  const perms = parsePermissions(m.permissions);
  return perms.includes("team.assign_creators") || perms.includes("workspace.all_creators") ? null : userId;
}

/** 404 when this person may only open their own chats and this one is not theirs. */
export async function assertOwnChat(userId: number, heldBy: number | null | undefined): Promise<void> {
  if ((await ownChatsOnly(userId)) !== null && heldBy !== userId) throw new HttpError(404, "Not found");
}

/** Chatters answer chats. Someone who may only take a chat over (a Supervisor) answers it once it is theirs. */
export async function assertMayReply(userId: number, heldBy: number | null): Promise<void> {
  if (!(await mayDo(userId, "inbox.reply")) && heldBy !== userId) throw new HttpError(403, "Take this chat over first.");
}

export async function requirePermission(userId: number, permission: TeamPermission | readonly TeamPermission[], refusal = "You do not have permission for that."): Promise<number> {
  const wanted = (Array.isArray(permission) ? permission : [permission]) as readonly TeamPermission[];
  const m = await membershipOf(userId);
  if (!m) return userId;
  if (m.status !== "active") throw new HttpError(403, "You do not have permission for that.");
  const perms = parsePermissions(m.permissions);
  if (!wanted.some((p) => perms.includes(p))) throw new HttpError(403, refusal);
  return m.owner_id;
}

/** The same, but also for an approved chatter on an account assigned to them, when they hold any of `permission` (default: view chats). */
export async function requireAccountAccess(ctx: Ctx, permission: TeamPermission | readonly TeamPermission[] = "inbox.view") {
  const id = ctx.params.accountId ?? "";
  if (!ACCOUNT_ID.test(id)) throw new HttpError(404, "Not found");
  return must(await accessibleAccount(ctx.user.id, id, permission), "Not found");
}

// ---- the user's own Venice or OpenRouter key: validated, stored encrypted, handed to the assistant only as a ready client
const KEY_SHAPE = /^\S{20,200}$/;
export async function setAiKey(userId: number, raw: string, model?: string, check?: (key: string) => Promise<void>): Promise<{ last4: string }> {
  const key = raw.trim();
  const service = serviceOfKey(key);
  const chosen = model ?? defaultModel(service);
  if (!AI_MODELS.some((m) => m.id === chosen)) throw new HttpError(400, "Pick one of the listed models.");
  if (!KEY_SHAPE.test(key)) throw new HttpError(400, "That does not look like a Venice or OpenRouter API key.");
  if (serviceOfModel(chosen) !== service) throw new HttpError(400, `This looks like a key of ${service}: pick one of the ${service} models.`);
  await (check ?? ((k) => checkVeniceKey(k, chosen)))(key);
  await saveAiKey(userId, encrypt(key), key.slice(-4), chosen);
  return { last4: key.slice(-4) };
}
export async function removeAiKey(userId: number): Promise<void> {
  await deleteAiKey(userId);
}
/** Asked when replies are switched on: without a connection and something to write with, the switch would be on and no fan would ever get an answer. */
export async function requireWriter(ownerUserId: number): Promise<void> {
  await requireConnection(ownerUserId);
  if (config.aiProvider === "none" && !(await getAiKey(ownerUserId))) throw new HttpError(400, `${AI_NAME} cannot write yet: the owner adds a Venice or OpenRouter key in the ${AI_NAME} tab first.`);
}
/** A ready client with this user's own Venice or OpenRouter key, or null when they have not added one. */
export async function aiClientFor(userId: number): Promise<VeniceClient | null> {
  const row = await getAiKey(userId);
  if (!row) return null;
  return clientFor(decrypt(row.key_enc), row.model ?? defaultModel("Venice"));
}
/** What the dashboard may show about the key: never the key itself. */
export async function aiKeyInfo(userId: number): Promise<{ last4: string; model: string | null } | null> {
  const row = await getAiKey(userId);
  return row ? { last4: row.key_last4, model: row.model } : null;
}

