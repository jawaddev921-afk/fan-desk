// Account endpoints: plain functions (ctx) => data. src/app/api/**/route.ts wires them to URLs.
import "server-only";
import { z } from "zod";
import { bus } from "../../lib/events.ts";
import { HttpError, parseBody, type Handler } from "../../lib/http.ts";
import { rateLimit } from "../auth/service.ts";
import { createGroup, deleteGroup, groupsOf, markSeen, membersOf, removedMembersOf, renameGroup, rolesOf, saveSettings, setGroupMembers, setGroupWeights } from "./queries.ts";
import { AccountPatchSchema, JoinTeamBody, parseSettings, MemberPatchBody, RoleBody, RolePatchBody, SaveAiKeyBody, SaveKeyBody } from "./schema.ts";
import { assertMayStartAuto, createTeamRole, deleteTeamRole, disconnect, hidePay, importAccounts, joinTeam, patchMember, registerWebhook, removeAiKey, removeTeamMember, requireAccountAccess, requireConnection, requirePermission, requireWriter, restoreTeamMember, saveApiKey, setAiKey, decideLeave, giveLeave, myAlerts, readMyAlerts, replyTarget, setReplyTarget, listLeaves, memberWork, myPerformance, nudge, pauseAuto, requestLeave, resumeAuto, teamActivity, teamInvite, teamPerformance, teamPresence, updateTeamRole } from "./service.ts";

const TEAM_MANAGE = ["team.add_remove_creators", "team.approve_remove_members", "team.assign_creators", "team.roles_management", "team.edit_member_settings"] as const;

export const saveKeyHandler: Handler = async ({ user, json }) => {
  const b = parseBody(SaveKeyBody, await json());
  return { ok: true, imported: await saveApiKey(user.id, b.apiKey) };
};

export const disconnectHandler: Handler = async ({ user }) => {
  const ownerId = await requirePermission(user.id, "team.add_remove_creators");
  await disconnect(ownerId);
  return { ok: true };
};

export const refreshAccountsHandler: Handler = async ({ user }) => {
  const ownerId = await requirePermission(user.id, "team.add_remove_creators");
  return { ok: true, imported: await importAccounts(ownerId) };
};

export const registerWebhookHandler: Handler = async ({ user }) => {
  const ownerId = await requirePermission(user.id, "team.add_remove_creators");
  await registerWebhook(ownerId);
  return { ok: true };
};

export const updateAccountHandler: Handler = async (ctx) => {
  const account = await requireAccountAccess(ctx, ["izzy.setup_settings", "izzy.turn_off"]);
  const { ai_enabled, send_mode, ...settings } = parseBody(AccountPatchSchema, await ctx.json(), "settings");
  const current = parseSettings(account.settings) as unknown as Record<string, unknown>; // parsed, so rows saved before a key existed compare against its default
  const next = settings as unknown as Record<string, unknown>;
  const settingsChanged = ["name", "persona", "menu", "rules", "humanSpendThreshold", "autoLimits"].some((k) => JSON.stringify(current[k]) !== JSON.stringify(next[k]));
  const turningOff = !ai_enabled && !!account.ai_enabled;
  const turningOn = ai_enabled && !account.ai_enabled;
  const modeChanged = send_mode !== account.send_mode;
  if (settingsChanged || modeChanged || turningOn) await requirePermission(ctx.user.id, "izzy.setup_settings");
  await assertMayStartAuto(ctx.user.id, { on: !!account.ai_enabled, mode: account.send_mode }, { on: ai_enabled, mode: send_mode });
  if (turningOff) await requirePermission(ctx.user.id, "izzy.turn_off");
  if (!settingsChanged && !modeChanged && !turningOn && !turningOff) await requirePermission(ctx.user.id, ["izzy.setup_settings", "izzy.turn_off"]);
  if (ai_enabled) await (turningOn ? requireWriter : requireConnection)(account.user_id);
  await saveSettings(account.account_id, JSON.stringify(settings), ai_enabled, send_mode);
  if (turningOff) await bus.emit("ai:off", account.account_id);
  if (ai_enabled && send_mode === "auto" && (turningOn || modeChanged)) await bus.emit("auto:on", account.account_id);
  return { ok: true };
};

export const saveAiKeyHandler: Handler = async ({ user, json }) => {
  await rateLimit(`ai-key:${user.id}`, 8, 10 * 60 * 1000, "Too many tries. Wait a few minutes.");
  const b = parseBody(SaveAiKeyBody, await json());
  return { ok: true, ...(await setAiKey(user.id, b.apiKey, b.model)) };
};
export const removeAiKeyHandler: Handler = async ({ user }) => {
  await removeAiKey(user.id);
  return { ok: true };
};

// ---- team: the owner sees the invite code, members and role definitions; a chatter joins with the code
export const teamHandler: Handler = async ({ user }) => {
  const ownerId = await requirePermission(user.id, TEAM_MANAGE);
  const [members, removed, roles, groups] = await Promise.all([membersOf(ownerId), removedMembersOf(ownerId), rolesOf(ownerId), groupsOf(ownerId)]);
  let invite: string | null = null;
  try {
    await requirePermission(user.id, "team.approve_remove_members");
    invite = await teamInvite(ownerId);
  } catch {
    invite = null;
  }
  return { invite, members: await hidePay(user.id, ownerId, members), removed: await hidePay(user.id, ownerId, removed), roles, groups };
};
export const teamActivityHandler: Handler = async ({ user }) => ({ items: await teamActivity(await requirePermission(user.id, "workspace.view_activity_log"), user.id) });
export const teamPerformanceHandler: Handler = async ({ user }) => ({ rows: await teamPerformance(await requirePermission(user.id, "team.dashboard_analytics")) });
export const teamInviteHandler: Handler = async ({ user }) => {
  const ownerId = await requirePermission(user.id, "team.approve_remove_members");
  return { invite: await teamInvite(ownerId, true) };
};
export const teamJoinHandler: Handler = async ({ user, json }) => {
  await joinTeam(user.id, parseBody(JoinTeamBody, await json()).token);
  return { ok: true };
};
export const approveMemberHandler: Handler = async (ctx) => {
  const b = parseBody(MemberPatchBody, await ctx.json());
  const ownerId = await requirePermission(ctx.user.id, ["team.approve_remove_members", "team.assign_creators", "team.edit_member_settings"]);
  await patchMember(ownerId, memberId(ctx), b, ctx.user.id);
  return { ok: true };
};
const RemoveBody = z.object({ reassignTo: z.number().int().positive().nullable().optional() });
export const removeMemberHandler: Handler = async (ctx) => {
  const ownerId = await requirePermission(ctx.user.id, "team.approve_remove_members");
  if (ctx.user.id === memberId(ctx)) throw new HttpError(403, "You do not have permission for that.");
  const body = parseBody(RemoveBody, await ctx.json().catch(() => ({})));
  return { ok: true, moved: await removeTeamMember(ownerId, memberId(ctx), ctx.user.id, body.reassignTo ?? null) };
};
/** What removing this member would move (their chats), for the dialog that asks where to send them. */
export const memberWorkHandler: Handler = async (ctx) => memberWork(await requirePermission(ctx.user.id, "team.approve_remove_members"), memberId(ctx), ctx.user.id);
export const restoreMemberHandler: Handler = async (ctx) => {
  const ownerId = await requirePermission(ctx.user.id, "team.approve_remove_members");
  await restoreTeamMember(ownerId, memberId(ctx), ctx.user.id);
  return { ok: true };
};
export const createRoleHandler: Handler = async ({ user, json }) => {
  const ownerId = await requirePermission(user.id, "team.roles_management");
  return { role: await createTeamRole(ownerId, parseBody(RoleBody, await json()), user.id) };
};
export const updateRoleHandler: Handler = async (ctx) => {
  const ownerId = await requirePermission(ctx.user.id, "team.roles_management");
  return { role: await updateTeamRole(ownerId, roleId(ctx), parseBody(RolePatchBody, await ctx.json()), ctx.user.id) };
};
export const deleteRoleHandler: Handler = async (ctx) => {
  const ownerId = await requirePermission(ctx.user.id, "team.roles_management");
  await deleteTeamRole(ownerId, roleId(ctx), ctx.user.id);
  return { ok: true };
};
const memberId = (ctx: { params: Record<string, string> }) => {
  const id = Number(ctx.params.userId);
  if (!Number.isInteger(id) || id < 1) throw new HttpError(404, "Not found");
  return id;
};
const roleId = (ctx: { params: Record<string, string> }) => {
  const id = Number(ctx.params.roleId);
  if (!Number.isInteger(id) || id < 1) throw new HttpError(404, "Not found");
  return id;
};

// ---- chatter groups (manual groups of chatters)
const GroupBody = z.object({ name: z.string().trim().min(1).max(60) });
const GroupMembersBody = z.object({ memberIds: z.array(z.number().int().positive()).max(200) });

export const createGroupHandler: Handler = async (ctx) => {
  const ownerId = await requirePermission(ctx.user.id, "team.assign_creators");
  const body = parseBody(GroupBody, await ctx.json());
  const id = await createGroup(ownerId, body.name);
  return { ok: true, id };
};

export const updateGroupHandler: Handler = async (ctx) => {
  const ownerId = await requirePermission(ctx.user.id, "team.assign_creators");
  const id = Number(ctx.params.groupId);
  if (!Number.isInteger(id) || id < 1) throw new HttpError(404, "Not found");
  const body = parseBody(z.object({
    name: z.string().trim().min(1).max(60).optional(),
    memberIds: z.array(z.number().int().positive()).max(200).optional(),
    weights: z.array(z.object({ userId: z.number().int().positive(), weight: z.number().int().min(1).max(100) })).max(200).optional(),
  }), await ctx.json());
  if (body.name !== undefined) await renameGroup(ownerId, id, body.name);
  if (body.memberIds !== undefined) {
    const members = await membersOf(ownerId);
    const active = new Set(members.filter((m) => m.status === "active").map((m) => m.user_id));
    await setGroupMembers(ownerId, id, body.memberIds.filter((uid) => active.has(uid)));
  }
  if (body.weights !== undefined) {
    const members = await membersOf(ownerId);
    const active = new Set(members.filter((m) => m.status === "active").map((m) => m.user_id));
    await setGroupWeights(ownerId, id, body.weights.filter((w) => active.has(w.userId)));
  }
  return { ok: true };
};

export const deleteGroupHandler: Handler = async (ctx) => {
  const ownerId = await requirePermission(ctx.user.id, "team.assign_creators");
  const id = Number(ctx.params.groupId);
  if (!Number.isInteger(id) || id < 1) throw new HttpError(404, "Not found");
  await deleteGroup(ownerId, id);
  return { ok: true };
};

const PauseBody = z.object({ paused: z.boolean(), reason: z.string().trim().max(200).optional() });
/** The kill switch. Anyone who may turn Jazz off can pause auto-send; only someone who may turn it on can resume it. */
export const autoPauseHandler: Handler = async (ctx) => {
  const { paused, reason } = parseBody(PauseBody, await ctx.json());
  const account = await requireAccountAccess(ctx, ["izzy.turn_off", "izzy.enable_auto"]); // sees the account: a refusal below is a 403, not a 404
  if (paused) {
    await requirePermission(ctx.user.id, ["izzy.turn_off", "izzy.enable_auto"]);
    await pauseAuto(account.account_id, reason || "Paused by a person", ctx.user.id);
  } else {
    await requirePermission(ctx.user.id, "izzy.enable_auto");
    await resumeAuto(account.account_id, ctx.user.id);
  }
  return { ok: true };
};

// ---- time off
const LeaveBody = z.object({ startsAt: z.number().int(), endsAt: z.number().int(), reason: z.string().trim().max(200).optional(), userId: z.number().int().positive().optional() });
const LeaveAction = z.discriminatedUnion("action", [
  z.object({ action: z.literal("approve") }),
  z.object({ action: z.literal("decline"), note: z.string().trim().max(200) }),
  z.object({ action: z.literal("cancel") }),
  z.object({ action: z.literal("move_chats"), to: z.number().int().positive().nullable() }),
]);
export const leavesHandler: Handler = async ({ user }) => listLeaves(user.id);
/** A member asks for time off; a manager who names `userId` marks that member away instead. */
export const requestLeaveHandler: Handler = async ({ user, json }) => {
  const b = parseBody(LeaveBody, await json());
  const id = b.userId !== undefined && b.userId !== user.id ? await giveLeave(user.id, b.userId, b) : await requestLeave(user.id, b);
  return { ok: true, id };
};
export const decideLeaveHandler: Handler = async (ctx) => {
  const id = Number(ctx.params.leaveId);
  if (!Number.isInteger(id) || id <= 0) throw new HttpError(404, "Not found");
  await decideLeave(ctx.user.id, id, parseBody(LeaveAction, await ctx.json()));
  return { ok: true };
};

// ---- reply target and alerts
/** The browser asks every 30 s while the app is on screen, so this is also where a member is marked as seen. Statuses go only to people who manage the team. */
export const alertsHandler: Handler = async ({ user, url }) => {
  await markSeen(user.id, url.searchParams.has("active"), Date.now());
  const ownerId = await requirePermission(user.id, TEAM_MANAGE).catch(() => null);
  return { ...(await myAlerts(user.id)), presence: ownerId === null ? {} : await teamPresence(ownerId) };
};
export const readAlertsHandler: Handler = async ({ user }) => { await readMyAlerts(user.id); return { ok: true }; };
export const replyTargetHandler: Handler = async ({ user }) => replyTarget(user.id);
export const setReplyTargetHandler: Handler = async ({ user, json }) => {
  const { minutes } = parseBody(z.object({ minutes: z.number().int() }), await json());
  await setReplyTarget(user.id, minutes);
  return { ok: true };
};

/** The caller's own numbers, for the Team page of a member who has no access to everyone's. */
export const myStatsHandler: Handler = async ({ user }) => myPerformance(user.id);

const NudgeBody = z.object({ accountId: z.string().regex(/^acct_[A-Za-z0-9_-]+$/), fanId: z.string().regex(/^\d{1,20}$/), to: z.enum(["chatter", "manager"]) });
/** "Nudge": remind the person below about a late chat (Team Manager to the chatter, Supervisor or Owner to the Team Manager). */
export const nudgeHandler: Handler = async ({ user, json }) => ({ ok: true, told: await nudge(user.id, parseBody(NudgeBody, await json())) });
