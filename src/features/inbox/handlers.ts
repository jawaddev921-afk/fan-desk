// Inbox endpoints: plain functions (ctx) => data. src/app/api/**/route.ts wires them to URLs.
import "server-only";
import { z } from "zod";
import { HttpError, must, parseBody, type Ctx, type Handler, type PublicHandler } from "../../lib/http.ts";
import { shrink } from "../../lib/image.ts";
import { config } from "../../lib/config.ts";
import { hmacHex, safeEqual } from "../../lib/crypto.ts";
import { takesChats, type TeamPermission } from "../accounts/types.ts";
import { assertOwnChat, ownChatsOnly, requireAccountAccess, verifyWebhook } from "../accounts/service.ts";
import { addFact, holderOfMessage, assignmentHistory, assignmentCounts, deleteFact, fanIdsInList, getFan, setAssigned, setFanMode, setLanguage, setNickname, setReminder, touchWriting } from "./queries.ts";
import { getAccount, membersOf, type Account } from "../accounts/queries.ts";
import { askForHelp, awayNow, handOffChat, noteForAccountManagers, recordEvent, requirePermission } from "../accounts/service.ts";
import { AI_NAME } from "../../config/ai.ts";
import { isAvatarUrl, MAX_FACTS_PER_FAN } from "./schema.ts";
import { fetchMedia, handBack, handleWebhook, handoffSummary, notificationsOf, refreshConversation, requestSync, requireFanId, setImportPaused } from "./service.ts";

/** The account the caller may use, and the fan named in the URL (404 when that fan is not this account's). */
async function fanOf(ctx: Ctx, permission: TeamPermission = "inbox.view") {
  const account = await requireAccountAccess(ctx, permission);
  const fan = must(await getFan(account.account_id, requireFanId(ctx.params.fanId)));
  await assertOwnChat(ctx.user.id, fan.assigned_user_id);
  return { account, fan };
}

// ---- OnlyFans side: webhook, sync, import
// OFMAPI calls this. The token in the URL picks the user; the signature proves the call is from OFMAPI.
export const webhookHandler: PublicHandler = async ({ req, params, text }) => {
  const token = params.token ?? "";
  if (!/^[A-Za-z0-9_-]{20,64}$/.test(token)) return new Response("not found", { status: 404 });
  const body = await text(1_000_000);
  const check = await verifyWebhook(token, body, req.headers.get("x-ofmapi-signature") ?? undefined);
  if ("status" in check) return new Response(check.status === 404 ? "not found" : "bad signature", { status: check.status });
  let event: any;
  try {
    event = JSON.parse(body);
  } catch {
    return new Response("bad json", { status: 400 });
  }
  await handleWebhook(check.userId, event, req.headers.get("x-ofmapi-idempotency-key") ?? undefined);
  return new Response("ok");
};

// "Sync now": starts the import again; the worker does the work in the background and the dashboard shows the progress.
export const syncHandler: Handler = async (ctx) => {
  const account = await requireAccountAccess(ctx, "team.add_remove_creators");
  await requestSync(account);
  return { ok: true };
};

// Pause or resume the background import of the account (the safe import's button).
export const importHandler: Handler = async (ctx) => {
  const account = await requireAccountAccess(ctx, "team.add_remove_creators");
  const b = parseBody(z.object({ action: z.enum(["pause", "resume"]) }), await ctx.json());
  await setImportPaused(account, b.action === "pause");
  return { ok: true };
};

// ---- photos and media of a chat
/** A photo we cannot get: 204 (not a 404) so the browser logs no error for every fan, cached so the page does not ask again at once. */
const noPhoto = () => new Response(null, { status: 204, headers: { "Cache-Control": "private, max-age=3600" } });

/**
 * A fan's photo, fetched by this server and passed on: the browser never has to reach OnlyFans (some networks block it), and
 * Content-Security-Policy keeps `img-src 'self'`. Only the address stored for that fan is fetched, never one from the request.
 */
export const avatarHandler: Handler = async (ctx) => {
  const account = await requireAccountAccess(ctx);
  const fan = requireFanId(ctx.url.searchParams.get("fan") ?? undefined);
  return fromWorker(ctx.url, { kind: "avatar", account: account.account_id, fan }) ?? avatarFile(account.account_id, fan);
};
async function avatarFile(accountId: string, fanId: string): Promise<Response> {
  const fan = await getFan(accountId, fanId);
  if (!fan || !isAvatarUrl(fan.avatar_url)) throw new HttpError(404, "Not found");
  let res: Response;
  try {
    res = await shrink(await fetch(fan.avatar_url, { signal: AbortSignal.timeout(8_000) }), 192);
  } catch {
    return noPhoto(); // the page falls back to initials
  }
  if (!res.ok || !res.body || !(res.headers.get("content-type") ?? "").startsWith("image/")) return noPhoto();
  return new Response(res.body, { headers: { "Content-Type": res.headers.get("content-type")!, "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff" } });
}

/** Called when a chat is opened: reads that one chat again (new messages, fresh media links). Does nothing if it was refreshed a moment ago. */
export const refreshFanHandler: Handler = async (ctx) => {
  const { account, fan } = await fanOf(ctx);
  return { ok: true, ...(await refreshConversation(account, fan.fan_id, ctx.url.searchParams.get("fast") ? { cooldownMs: 10_000 } : {})) }; // ?fast=1: a chat being watched live (Try Jazz with a real fan)
};

/** A photo/video/audio of one of this account's messages, by message and media id: fetched with the user's own key and streamed (the key and the provider's links never reach the browser). */
export const mediaHandler: Handler = async (ctx) => {
  const account = await requireAccountAccess(ctx);
  const messageId = Number(ctx.url.searchParams.get("message"));
  const mediaId = ctx.url.searchParams.get("media") ?? "";
  if (!Number.isInteger(messageId) || !mediaId) throw new HttpError(404, "Not found");
  await assertOwnChat(ctx.user.id, await holderOfMessage(account.account_id, messageId));
  return fromWorker(ctx.url, { kind: "media", account: account.account_id, message: String(messageId), media: mediaId, ...(ctx.url.searchParams.has("blurred") && { blurred: "1" }) }) ?? mediaFile(account, messageId, mediaId, ctx.req.headers.get("range"));
};
async function mediaFile(account: Account, messageId: number, mediaId: string, range: string | null): Promise<Response> {
  const res = await fetchMedia(account, messageId, mediaId, range);
  if (!res?.body) throw new HttpError(404, "Media not available");
  const type = res.headers.get("content-type") ?? "";
  if (!/^(image|video|audio)\//.test(type)) throw new HttpError(415, "Not a media file");
  const part = res.status === 206 ? res.headers.get("content-range") : null; // a part of a video
  return new Response(res.body, { status: part ? 206 : 200, headers: { "Content-Type": type, "Cache-Control": "private, max-age=2592000, immutable", "X-Content-Type-Options": "nosniff", ...(part && { "Content-Range": part, "Accept-Ranges": "bytes" }) } });
}

// ---- photos and videos from the worker: the site checks who asks and answers with a signed address, the worker sends the file. Data costs a tenth there.
const LINK_WINDOW_MS = 12 * 60 * 60_000;
const signature = (query: string) => hmacHex(config.appSecret, `media-link:${query}`);

/** A redirect to the worker, or null when the site must send the file itself: no worker address, or the page is trying again because the first try failed. */
function fromWorker(asked: URL, what: Record<string, string>): Response | null {
  if (!config.mediaUrl || asked.searchParams.has("retry")) return null;
  const until = (Math.floor(Date.now() / LINK_WINDOW_MS) + 2) * LINK_WINDOW_MS; // the same address for 12 hours, so the browser's own copy is used again; it works for 24 at most
  const query = new URLSearchParams({ ...what, until: String(until) }).toString();
  return new Response(null, { status: 302, headers: { Location: `${config.mediaUrl}/file?${query}&sig=${signature(query)}`, "Cache-Control": "private, max-age=3600" } });
}

/** What the worker answers for an address made by `fromWorker`. There is no login here: only the signature counts, and every part of the address is signed. */
export async function serveSignedFile(url: URL, range: string | null): Promise<Response> {
  const [query = "", sig = ""] = url.search.slice(1).split("&sig=");
  const q = new URLSearchParams(query);
  if (!safeEqual(sig, signature(query)) || !(Number(q.get("until")) > Date.now())) throw new HttpError(403, "This link is not valid any more.");
  const account = await getAccount(q.get("account") ?? "");
  if (!account) throw new HttpError(404, "Not found");
  return q.get("kind") === "avatar" ? avatarFile(account.account_id, q.get("fan") ?? "") : mediaFile(account, Number(q.get("message")), q.get("media") ?? "", range);
}

// ---- who answers this fan: the AI or a person
export const takeoverHandler: Handler = async (ctx) => {
  const { account, fan } = await fanOf(ctx, "inbox.reply");
  await setFanMode(account.account_id, fan.fan_id, "human", "taken over from dashboard");
  if (fan.assigned_user_id == null) await setAssigned(account.account_id, fan.fan_id, ctx.user.id).catch(() => {});
  return { ok: true };
};
export const releaseHandler: Handler = async (ctx) => {
  const { account, fan } = await fanOf(ctx, "izzy.turn_on_escalated");
  await handBack(ctx.user.id, fan);
  if (fan.mode === "human") await recordEvent(account.user_id, ctx.user.id, "jazz.on", `turned ${AI_NAME} on for ${fan.nickname || fan.name || fan.username || fan.fan_id}`, { accountId: account.account_id, fanId: fan.fan_id });
  return { ok: true };
};

// ---- what is known about a fan: a chatter may add and remove these too
const FactBody = z.object({ kind: z.enum(["preference", "note"]), label: z.string().trim().max(30).optional(), text: z.string().trim().min(1).max(200), tellAccountManager: z.boolean().default(false) });

export const addFactHandler: Handler = async (ctx) => {
  const { account, fan } = await fanOf(ctx, "inbox.notes");
  const b = parseBody(FactBody, await ctx.json());
  const added = await addFact(account.account_id, fan.fan_id, { kind: b.kind, label: b.kind === "note" ? b.label || null : null, text: b.text, source: "manual" }, MAX_FACTS_PER_FAN);
  if (!added) throw new HttpError(409, "That is already noted, or this fan has the most notes allowed.");
  // "Tell the Account Manager": what a chatter learns about a fan is what Jazz should be taught
  const told = b.tellAccountManager ? await noteForAccountManagers(ctx.user.id, { ownerId: account.user_id, accountId: account.account_id, fanId: fan.fan_id, fanLabel: fan.nickname || fan.name || fan.username || fan.fan_id, note: b.text }) : 0;
  return { ok: true, told };
};

export const deleteFactHandler: Handler = async (ctx) => {
  const { account, fan } = await fanOf(ctx, "inbox.notes");
  const id = Number(ctx.params.factId);
  if (!Number.isInteger(id) || id < 1) throw new HttpError(404, "Not found");
  await deleteFact(account.account_id, fan.fan_id, id);
  return { ok: true };
};

// ---- small per-fan settings (the route is called "nickname", but it also sets the language and a reminder)
const FanSettingsBody = z.object({
  nickname: z.string().max(40).optional(),
  remindMinutes: z.number().int().min(1).max(60 * 24 * 365).nullable().optional(), // null clears the reminder
  language: z.string().max(40).nullable().optional(),
  assignedUserId: z.number().int().positive().nullable().optional(), // null unassigns
});

export const nicknameHandler: Handler = async (ctx) => {
  const body = parseBody(FanSettingsBody, await ctx.json());
  // Notes belong to the chatter; handing a chat to someone is team management and is checked below (team.assign_creators).
  const writesNotes = body.nickname !== undefined || body.language !== undefined || body.remindMinutes !== undefined;
  const { account, fan } = await fanOf(ctx, writesNotes ? "inbox.notes" : "inbox.view");
  if (body.nickname !== undefined) await setNickname(account.account_id, fan.fan_id, body.nickname);
  if (body.language !== undefined) await setLanguage(account.account_id, fan.fan_id, body.language);
  if (body.remindMinutes !== undefined) await setReminder(account.account_id, fan.fan_id, body.remindMinutes == null ? null : Date.now() + body.remindMinutes * 60_000);
  if (body.assignedUserId !== undefined) {
    // Assigning chats is team management (Team Manager / Supervisor / Owner).
    const ownerId = account.user_id;
    const members = await membersOf(ownerId);
    if (ctx.user.id !== ownerId) {
      const actorOwner = await requirePermission(ctx.user.id, "team.assign_creators");
      if (actorOwner !== ownerId) throw new HttpError(403, "You do not have permission for that.");
    }
    if (body.assignedUserId !== null) {
      const target = members.find((m) => m.user_id === body.assignedUserId && m.status === "active");
      if (!target) throw new HttpError(400, "Pick an active team member.");
      if (!takesChats(target)) throw new HttpError(400, "Pick a chatter to assign this chat to.");
      if ((await awayNow(ownerId)).has(target.user_id)) throw new HttpError(400, `${target.name ?? target.email} is away right now. Pick someone who is working.`);
    }
    await setAssigned(account.account_id, fan.fan_id, body.assignedUserId, ctx.user.id);
    if (body.assignedUserId !== null && body.assignedUserId !== fan.assigned_user_id) await handOffChat(ctx.user.id, body.assignedUserId, { ownerId, accountId: account.account_id, fanId: fan.fan_id, summary: await handoffSummary(account.account_id, fan) });
  }
  return { ok: true };
};

export const notificationsHandler: Handler = async (ctx) => notificationsOf((await requireAccountAccess(ctx)).account_id, await ownChatsOnly(ctx.user.id));

const AssignListBody = z.object({
  listId: z.number().int().positive(),
  assignToUserIds: z.array(z.number().int().positive()).max(50).optional(),
  weights: z.array(z.object({ userId: z.number().int().positive(), weight: z.number().int().min(1).max(100) })).max(50).optional(),
  onlyUnassigned: z.boolean().optional(),
});

/** Assign fans from a Creator fan list to chatters (round robin). */
export const assignListHandler: Handler = async (ctx) => {
  const account = await requireAccountAccess(ctx);
  const ownerId = account.user_id;
  if (ctx.user.id !== ownerId) {
    const actorOwner = await requirePermission(ctx.user.id, "team.assign_creators");
    if (actorOwner !== ownerId) throw new HttpError(403, "You do not have permission for that.");
  }
  const body = parseBody(AssignListBody, await ctx.json());
  const members = await membersOf(ownerId);
  const away = await awayNow(ownerId);
  const canTakeChats = (id: number) => members.some((m) => m.user_id === id && takesChats(m) && !away.has(id));
  const weighted = (body.weights ?? []).filter((w) => canTakeChats(w.userId) && w.weight > 0);
  const ids = weighted.length
    ? weighted.flatMap((w) => Array(Math.min(100, Math.max(1, w.weight))).fill(w.userId))
    : (body.assignToUserIds ?? []).filter(canTakeChats);
  if (!ids.length) throw new HttpError(400, "Pick active chatters who are not away.");
  const fanIds = await fanIdsInList(account.account_id, body.listId, !!body.onlyUnassigned);
  let i = 0;
  for (const fanId of fanIds) { await setAssigned(account.account_id, fanId, ids[i % ids.length]!, ctx.user.id); i++; }
  return { ok: true, count: fanIds.length, skipped: body.onlyUnassigned ? undefined : 0 };
};

/** Sent every few seconds while someone types a reply: notes that they are writing and answers who else is, so two people do not answer the same fan. */
export const writingHandler: Handler = async (ctx) => {
  const { account, fan } = await fanOf(ctx, "inbox.reply");
  return { others: await touchWriting(account.account_id, fan.fan_id, ctx.user.id) };
};

/** "Ask for help": tells the Team Manager (the next rung up when there is none) about this chat, with a short note. */
export const helpHandler: Handler = async (ctx) => {
  const { account, fan } = await fanOf(ctx, "inbox.reply");
  const { note } = parseBody(z.object({ note: z.string().max(200).default("") }), await ctx.json());
  const told = await askForHelp(ctx.user.id, { ownerId: account.user_id, accountId: account.account_id, fanId: fan.fan_id, fanLabel: fan.nickname || fan.name || fan.username || fan.fan_id, note });
  if (!told) throw new HttpError(409, "There is nobody else to ask right now.");
  return { ok: true, told };
};

/** Who holds how many of this account's chats: the numbers behind the Team page's Assignment overview. Everyone who may work chats is listed, even with none. */
export const assignmentOverviewHandler: Handler = async (ctx) => {
  const account = await requireAccountAccess(ctx, "team.assign_creators");
  const [counts, members] = await Promise.all([assignmentCounts(account.account_id), membersOf(account.user_id)]);
  const held = new Map(counts.map((c) => [c.user_id, c.n]));
  const by = members
    .filter(takesChats)
    .map((m) => ({ id: m.user_id, name: m.name || m.email, count: held.get(m.user_id) ?? 0 }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
  const unassigned = held.get(null) ?? 0;
  const assigned = counts.filter((c) => c.user_id !== null).reduce((n, c) => n + c.n, 0);
  return { total: unassigned + assigned, assigned, unassigned, by };
};

/**
 * Emergency: a Supervisor or the Owner takes a chat from its chatter and answers it. The chat becomes theirs, it goes to a person, and the log says who took what from whom.
 * Chatters answer chats; this is the exception, and it leaves a trace.
 */
export const takeOverChatHandler: Handler = async (ctx) => {
  const { account, fan } = await fanOf(ctx, "inbox.take_over");
  await setFanMode(account.account_id, fan.fan_id, "human", "taken over by a manager");
  await setAssigned(account.account_id, fan.fan_id, ctx.user.id, ctx.user.id);
  const label = fan.nickname || fan.name || fan.username || fan.fan_id;
  await recordEvent(account.user_id, ctx.user.id, "chat.taken_over", `took over ${label}${fan.assigned_name ? ` from ${fan.assigned_name}` : " (nobody held it)"}`, { accountId: account.account_id, fanId: fan.fan_id, severity: "important" });
  return { ok: true };
};

/** Who held this chat before, for the manager strip. */
export const assignmentHistoryHandler: Handler = async (ctx) => {
  const { account, fan } = await fanOf(ctx);
  return { events: await assignmentHistory(account.account_id, fan.fan_id) };
};
