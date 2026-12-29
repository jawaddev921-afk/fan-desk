// Creator endpoints. Every one is for one of the user's own accounts.
import "server-only";
import { z } from "zod";
import { config } from "../../lib/config.ts";
import { bus } from "../../lib/events.ts";
import { shrink } from "../../lib/image.ts";
import { HttpError, must, parseBody, type Ctx, type Handler, type PublicHandler } from "../../lib/http.ts";
import { setSendModes } from "../accounts/queries.ts";
import { assertMayStartAuto, recordEvent, requireAccountAccess, requirePermission } from "../accounts/service.ts";
import { isAvatarUrl } from "../inbox/schema.ts";
import { BUMP_TRIGGERS, cleanAdvanced, cleanTargeting, taughtLine } from "./schema.ts";
import { cancelMass, changeListMembers, massAudience, massSends, sendMass, followingsOf, previewFans, copyFrom, createBioRequest, createItem, creatorOf, itemsOf, importOfList, removeItem, requestedBio, saveItem, saveRequestedBio, sentPpvs, widelySentMessages, updateAdvanced, updateBio, updateFlags, updateTargeting, updateTrain, vaultFolders, vaultPage, vaultThumb, ofLists } from "./service.ts";
import { bioRowOf, itemKindOf } from "./queries.ts";
import type { ItemKind } from "./types.ts";
import type { TeamPermission } from "../accounts/types.ts";

const BioBody = z.object({ values: z.record(z.string().max(40), z.union([z.string().max(2000), z.array(z.string().max(80)).max(40)])) });
const text = (max: number) => z.string().trim().max(max);
const ITEM_DATA = {
  product: z.object({ name: text(80).min(1, "Give the product a name"), price: z.number().min(0).max(10000), description: text(1000), tags: z.array(text(40)).max(20), progression: z.number().int().min(1).max(4), bundle: z.boolean(), media: z.array(z.object({ id: text(80), type: text(20), free: z.boolean().optional() })).max(200) }),
  bump: z.object({ message: text(1000).min(1, "Write the message"), price: z.number().min(0).max(500), trigger: z.enum(BUMP_TRIGGERS), media: z.array(z.object({ id: text(80), type: text(20), free: z.boolean().optional() })).max(200).default([]), onlyLists: z.array(z.number().int()).max(200).default([]), neverLists: z.array(z.number().int()).max(200).default([]) }),
  script: z.object({ name: text(80).min(1, "Give the script a name"), trigger: text(300).min(1, "Describe when the script starts"), steps: z.array(text(1000).min(1)).min(1, "Add at least one message").max(20), expiresHours: z.number().min(0).max(720).optional(), exitOn: z.boolean().optional(), startsOn: z.enum(["jazz", "keywords", "content", "subscribe", "resubscribe", "online", "like", "tip", "buy", "expire"]).optional(), keywords: z.array(text(40).min(1)).max(20).optional(), stepOptions: z.array(z.object({ mode: z.enum(["exact", "rewrite"]).optional(), afterReply: z.boolean().optional(), waitMinutes: z.number().min(0).max(10080).optional(), productId: z.number().int().min(0).nullable().optional() })).max(20).optional(), exitLimit: z.number().int().min(1).max(50).optional(), versionOf: z.number().int().min(1).optional(), gapDays: z.number().min(1).max(365).optional() }).refine((x) => x.startsOn !== "keywords" || (x.keywords ?? []).some((k) => k.trim()), { message: "Add at least one keyword", path: ["keywords"] }),
  update: z.object({ content: text(500).min(1, "Write the update"), endsAt: z.number(), startsAt: z.number().optional(), auto: z.boolean().optional() }),
  fanlist: z.object({ name: text(60).min(1, "Give the list a name"), description: text(500).optional(), ofId: z.string().max(40).nullable(), count: z.number().int().min(0).nullable(), rules: z.unknown().optional(), updatedAt: z.number().optional() }),
  flow: z.object({
    title: text(80).min(1, "Give the flow a title"),
    nodes: z.array(z.object({ id: text(40).min(1), kind: z.enum(["start", "delay", "condition", "message", "tag", "merge"]), parent: text(40).nullable(), branch: z.enum(["true", "false"]).nullable(), config: z.record(z.string().max(40), z.union([z.string().max(2000), z.number(), z.boolean(), z.array(z.object({ id: text(80), type: text(20), free: z.boolean().optional() })).max(100)])) })).min(1).max(80),
    exit: z.object({ superFan: z.boolean(), spentOn: z.boolean(), spent: z.number().min(0).max(1_000_000) }),
    goal: z.object({ on: z.boolean(), amount: z.number().min(0).max(1_000_000) }),
    status: z.enum(["draft", "active", "stopped"]),
    editedAt: z.number(),
  }),
  sample: z.object({ category: text(40).min(1, "Choose a category"), title: text(80).min(1, "Give the sample a title"), fan: z.array(text(500).min(1)).min(1, "Add at least one fan message").max(10) }),
} as const;
const Kind = z.enum(["update", "product", "bump", "script", "sample", "fanlist", "flow"]);
const ItemBody = z.object({ kind: Kind, live: z.boolean(), data: z.unknown() });

const idOf = (ctx: Ctx, key: string) => must(/^\d{1,9}$/.test(ctx.params[key] ?? "") ? Number(ctx.params[key]) : null);
const permForKind = (kind: ItemKind): TeamPermission =>
  kind === "fanlist" ? "workspace.fan_lists" : kind === "flow" ? "workspace.automations" : "izzy.setup_content";

const CREATOR_READ = ["izzy.setup_settings", "izzy.setup_content", "izzy.turn_off", "izzy.turn_on_time_wasters", "izzy.chat_monitoring"] as const;
const VAULT_READ = ["izzy.setup_content", "inbox.reply", "jazz.use", "library.use", "outbox.approve"] as const;
const SHARED_READ = ["izzy.setup_content", "izzy.setup_settings", "workspace.fan_lists", "inbox.reply", "jazz.use", "library.use", "outbox.approve", "inbox.view"] as const;

/** The activity log line "taught Jazz": who changed what Jazz knows or sells. */
const taught = (ctx: Ctx, account: { user_id: number; account_id: string }, what: string) =>
  recordEvent(account.user_id, ctx.user.id, "jazz.taught", what, { accountId: account.account_id });

const itemBody = async (ctx: Ctx) => {
  const b = parseBody(ItemBody, await ctx.json());
  return { kind: b.kind as ItemKind, live: b.live, data: parseBody(ITEM_DATA[b.kind] as z.ZodType<unknown>, b.data, b.kind) };
};

export const creatorHandler: Handler = async (ctx) => {
  const account = await requireAccountAccess(ctx, CREATOR_READ);
  return creatorOf(account.account_id);
};
export const saveBioHandler: Handler = async (ctx) => {
  const account = await requireAccountAccess(ctx, "izzy.setup_content");
  await updateBio(account.account_id, parseBody(BioBody, await ctx.json()).values);
  await taught(ctx, account, "changed the Bio");
  return { ok: true };
};
export const trainHandler: Handler = async (ctx) => {
  const account = await requireAccountAccess(ctx, "izzy.setup_content");
  const b = parseBody(z.object({ key: z.string().max(60), response: z.string().max(2000) }), await ctx.json());
  await updateTrain(account.account_id, b.key, b.response);
  await taught(ctx, account, "changed a Train answer");
  return { ok: true };
};
export const copyBioHandler: Handler = async (ctx) => {
  const to = await requireAccountAccess(ctx, "izzy.setup_content");
  const b = parseBody(z.object({ fromAccountId: z.string().max(80), what: z.enum(["bio", "train"]).default("bio") }), await ctx.json());
  await requireAccountAccess({ ...ctx, params: { ...ctx.params, accountId: b.fromAccountId } }, "izzy.setup_content");
  await copyFrom(b.what, to.account_id, b.fromAccountId);
  await taught(ctx, to, `copied the ${b.what === "bio" ? "Bio" : "Train answers"} from another creator`);
  return { ok: true };
};
export const flagsHandler: Handler = async (ctx) => {
  const account = await requireAccountAccess(ctx, ["izzy.setup_settings", "izzy.turn_off"]);
  const Mode = z.enum(["draft", "auto"]).optional();
  const patch = parseBody(z.object({ enabled: z.boolean().optional(), bump: z.boolean().optional(), handleChats: z.boolean().optional(), sendMode: Mode, bumpMode: Mode }), await ctx.json());
  const current = (await bioRowOf(account.account_id)).flags;
  const nextEnabled = patch.enabled ?? current.enabled;
  const nextHandle = patch.handleChats ?? (account.ai_enabled === 1);
  const nextBump = patch.bump ?? current.bump;
  const sendMode = patch.sendMode ?? account.send_mode, bumpMode = patch.bumpMode ?? account.bump_mode;
  const turningOff = (patch.enabled === false) || (patch.handleChats === false);
  const settingsChange = (patch.enabled === true && !current.enabled) || (patch.handleChats === true && account.ai_enabled !== 1) || (patch.bump === true && !current.bump) || sendMode !== account.send_mode || bumpMode !== account.bump_mode;
  if (turningOff) await requirePermission(ctx.user.id, "izzy.turn_off");
  if (settingsChange) await requirePermission(ctx.user.id, "izzy.setup_settings");
  if (!turningOff && !settingsChange) await requirePermission(ctx.user.id, ["izzy.setup_settings", "izzy.turn_off"]);
  await assertMayStartAuto(ctx.user.id, { on: current.enabled && account.ai_enabled === 1, mode: account.send_mode }, { on: nextEnabled && nextHandle, mode: sendMode });
  await assertMayStartAuto(ctx.user.id, { on: current.enabled && current.bump, mode: account.bump_mode }, { on: nextEnabled && nextBump, mode: bumpMode });
  await setSendModes(account.account_id, sendMode, bumpMode);
  // preserve no-op shape
  await updateFlags(account.user_id, account.account_id, { enabled: nextEnabled !== current.enabled ? nextEnabled : undefined, bump: patch.bump, handleChats: patch.handleChats });
  const wasAuto = current.enabled && account.ai_enabled === 1 && account.send_mode === "auto";
  if (nextEnabled && nextHandle && sendMode === "auto" && !wasAuto) await bus.emit("auto:on", account.account_id);
  return { ok: true };
};
export const listItemsHandler: Handler = async (ctx) => {
  const kind = parseBody(Kind, ctx.url.searchParams.get("kind"), "kind") as ItemKind;
  const perm = kind === "fanlist" ? (["workspace.fan_lists", "team.assign_creators"] as const) : permForKind(kind);
  const account = await requireAccountAccess(ctx, perm);
  return { items: await itemsOf(account.account_id, kind) };
};
export const addItemHandler: Handler = async (ctx) => {
  const b = await itemBody(ctx);
  const account = await requireAccountAccess(ctx, permForKind(b.kind));
  await createItem(account.account_id, b.kind, b.live, b.data);
  await taught(ctx, account, taughtLine("added", b.kind, b.data));
  return { ok: true };
};
export const updateItemHandler: Handler = async (ctx) => {
  const b = await itemBody(ctx);
  const account = await requireAccountAccess(ctx, [permForKind(b.kind), "izzy.setup_content", "workspace.fan_lists", "workspace.automations"]);
  const id = idOf(ctx, "itemId");
  const storedKind = await itemKindOf(account.account_id, id);
  if (!storedKind) throw new HttpError(404, "Not found");
  if (storedKind !== b.kind) throw new HttpError(400, "Item kind does not match.");
  await requirePermission(ctx.user.id, permForKind(storedKind));
  await saveItem(account.account_id, id, storedKind, b.live, b.data);
  await taught(ctx, account, taughtLine("changed", storedKind, b.data));
  return { ok: true };
};
export const deleteItemHandler: Handler = async (ctx) => {
  const id = idOf(ctx, "itemId");
  const account = await requireAccountAccess(ctx, ["izzy.setup_content", "workspace.fan_lists", "workspace.automations"]);
  const storedKind = await itemKindOf(account.account_id, id);
  if (!storedKind) throw new HttpError(404, "Not found");
  await requirePermission(ctx.user.id, permForKind(storedKind));
  const gone = (await itemsOf(account.account_id, storedKind)).find((i) => i.id === id);
  await removeItem(account.account_id, id);
  await taught(ctx, account, taughtLine("deleted", storedKind, gone?.data));
  return { ok: true };
};

/** The creator's own profile photo, fetched from the stored provider address and served from our origin (CSP keeps `img-src 'self'`). */
export const photoHandler: Handler = async (ctx) => {
  const account = await requireAccountAccess(ctx, SHARED_READ);
  if (!isAvatarUrl(account.avatar_url)) throw new HttpError(404, "Not found");
  let res: Response;
  try {
    res = await shrink(await fetch(account.avatar_url, { signal: AbortSignal.timeout(8_000) }), 256);
  } catch {
    throw new HttpError(404, "Photo not available");
  }
  if (!res.ok || !res.body || !(res.headers.get("content-type") ?? "").startsWith("image/")) throw new HttpError(404, "Photo not available");
  return new Response(res.body, { headers: { "Content-Type": res.headers.get("content-type")!, "Cache-Control": "private, max-age=86400", "X-Content-Type-Options": "nosniff" } });
};

/** Makes a link the creator can open to fill in her own bio (valid 7 days). */
export const requestLinkHandler: Handler = async (ctx) => {
  const account = await requireAccountAccess(ctx, "izzy.setup_content");
  const token = await createBioRequest(account.account_id);
  return { url: `${config.publicUrl ?? ctx.url.origin}/request/${token}` };
};
// The two handlers below are public: the link itself is the secret (43 random characters, only its hash is stored, 7 days, rate limited).
export const requestGetHandler: PublicHandler = async (ctx) => requestedBio(ctx.params.token);
export const requestSaveHandler: PublicHandler = async (ctx) => {
  await saveRequestedBio(ctx.params.token, parseBody(BioBody, await ctx.json()).values);
  return { ok: true };
};

export const vaultHandler: Handler = async (ctx) => {
  const account = await requireAccountAccess(ctx, VAULT_READ);
  const p = ctx.url.searchParams;
  const type = p.get("type") ?? "";
  return vaultPage(account.user_id, account.account_id, {
    cursor: p.get("cursor") ?? undefined,
    folder: p.get("folder")?.replace(/\D/g, "").slice(0, 20) || undefined,
    type: ["photo", "video", "audio", "gif"].includes(type) ? type : undefined,
    query: p.get("query")?.trim().slice(0, 80) || undefined,
  });
};
export const vaultFoldersHandler: Handler = async (ctx) => {
  const account = await requireAccountAccess(ctx, VAULT_READ);
  return { folders: await vaultFolders(account.user_id, account.account_id) };
};
export const followingsHandler: Handler = async (ctx) => {
  const account = await requireAccountAccess(ctx, ["izzy.setup_content", "izzy.setup_settings"]);
  return { followings: await followingsOf(account.user_id, account.account_id) };
};
export const ofListsHandler: Handler = async (ctx) => {
  const account = await requireAccountAccess(ctx, ["workspace.fan_lists", "izzy.setup_content", "izzy.setup_settings"]);
  return { lists: await ofLists(account.user_id, account.account_id) };
};
export const ppvsHandler: Handler = async (ctx) => {
  const account = await requireAccountAccess(ctx, SHARED_READ);
  const kind = ctx.url.searchParams.get("kind");
  return { ppvs: kind === "best" || kind === "mass" ? await widelySentMessages(account.account_id, kind) : await sentPpvs(account.account_id) };
};
export const advancedHandler: Handler = async (ctx) => {
  const account = await requireAccountAccess(ctx, "izzy.setup_settings");
  await updateAdvanced(account.account_id, parseBody(z.unknown(), await ctx.json()));
  return { ok: true };
};
export const fanPreviewHandler: Handler = async (ctx) => {
  const account = await requireAccountAccess(ctx, ["workspace.fan_lists", "izzy.setup_settings", "izzy.setup_content"]);
  const b = parseBody(z.object({ rules: z.unknown(), q: z.string().max(60).optional(), page: z.number().int().min(1).max(100000).optional(), size: z.number().int().min(5).max(500).optional(), desc: z.boolean().optional(), sort: z.enum(["spend", "joined", "last", "name"]).optional(), listId: z.number().int().optional() }), await ctx.json());
  return previewFans(account.account_id, b.rules, b.q ?? "", { page: b.page ?? 1, size: b.size ?? 10, desc: b.desc ?? true, sort: b.sort }, b.listId);
};
export const listMembersHandler: Handler = async (ctx) => {
  const account = await requireAccountAccess(ctx, "workspace.fan_lists");
  const listId = Number(ctx.params.listId);
  if (!Number.isInteger(listId)) throw new HttpError(400, "Bad list");
  const b = parseBody(z.object({ fanIds: z.array(z.string().max(40)).min(1).max(500), action: z.enum(["add", "remove"]) }), await ctx.json());
  return changeListMembers(account.account_id, listId, b.fanIds, b.action);
};
export const targetingHandler: Handler = async (ctx) => {
  const account = await requireAccountAccess(ctx, ["izzy.setup_settings", "izzy.turn_on_time_wasters"]);
  const b = parseBody(z.object({ chats: z.unknown().optional(), bump: z.unknown().optional() }), await ctx.json());
  const current = cleanTargeting((await bioRowOf(account.account_id)).targeting);
  const next = cleanTargeting({ chats: b.chats ?? current.chats, bump: b.bump ?? current.bump });
  const timeWastersChanged = JSON.stringify(next.chats.timeWasters) !== JSON.stringify(current.chats.timeWasters);
  const chatsOtherChanged = JSON.stringify({ ...next.chats, timeWasters: null }) !== JSON.stringify({ ...current.chats, timeWasters: null });
  const bumpChanged = JSON.stringify(next.bump) !== JSON.stringify(current.bump);
  if (timeWastersChanged) await requirePermission(ctx.user.id, "izzy.turn_on_time_wasters");
  if (chatsOtherChanged || bumpChanged) await requirePermission(ctx.user.id, "izzy.setup_settings");
  if (!timeWastersChanged && !chatsOtherChanged && !bumpChanged) await requirePermission(ctx.user.id, ["izzy.setup_settings", "izzy.turn_on_time_wasters"]);
  await updateTargeting(account.account_id, b);
  return { ok: true };
};
export const vaultThumbHandler: Handler = async (ctx) => {
  const account = await requireAccountAccess(ctx, VAULT_READ);
  const res = await vaultThumb(account.user_id, account.account_id, (ctx.url.searchParams.get("id") ?? "").slice(0, 40));
  if (!res || !res.body || !(res.headers.get("content-type") ?? "").startsWith("image/")) throw new HttpError(404, "Not available");
  return new Response(res.body, { headers: { "Content-Type": res.headers.get("content-type")!, "Cache-Control": "private, max-age=600", "X-Content-Type-Options": "nosniff" } });
};

export const importListHandler: Handler = async (ctx) => {
  const account = await requireAccountAccess(ctx, "workspace.fan_lists");
  const b = parseBody(z.object({ name: text(60).min(1, "Give the list a name"), ofId: z.string().regex(/^[\w-]{1,30}$/) }), await ctx.json());
  await importOfList(account.user_id, account.account_id, b.name, b.ofId);
  return { ok: true };
};

// ---- mass messages (Super Mass)
const listIds = z.array(z.number().int()).max(200);
const MassBody = z.object({
  id: z.uuid(), text: text(5000), media: z.array(z.object({ id: z.string().regex(/^\d{1,15}$/, "This media cannot be sent"), free: z.boolean().optional() })).max(200), tags: z.array(z.number().int().positive()).max(10),
  price: z.number(), rules: z.unknown(), lists: listIds, exclude: listIds, audience: text(80), scheduleAt: z.number().int().nullable(),
  expected: z.number().int().min(1).optional(), // the number of fans the person said yes to; without it nothing is sent, only counted
}).refine((m) => m.text || m.media.length, "Write a message or add media")
  .refine((m) => !/\{name\}/i.test(m.text), "Take {name} out: a mass message goes out with the same words to everyone")
  .refine((m) => (m.media.some((x) => !x.free) ? m.price >= 3 && m.price <= 200 : m.price === 0), "The price must be between $3 and $200, and only for paid media");
/** Building one is `workspace.super_mass`; sending it is its own permission. */
export const massListHandler: Handler = async (ctx) => ({ sends: await massSends((await requireAccountAccess(ctx, "workspace.super_mass")).account_id) });
export const massSendHandler: Handler = async (ctx) => {
  const account = await requireAccountAccess(ctx, "ofm.mass_message");
  const { expected, ...m } = parseBody(MassBody, await ctx.json());
  if (expected === undefined) return { count: (await massAudience(account.account_id, m)).length };
  const r = await sendMass(account.user_id, ctx.user.id, account.account_id, m, expected);
  const what = r.status === "scheduled" ? "scheduled a mass message" : r.status === "sent" ? "sent a mass message" : r.status === "failed" ? "tried to send a mass message (it failed)" : "sent a mass message (OnlyFans did not confirm it)";
  await recordEvent(account.user_id, ctx.user.id, `mass.${r.status}`, `${what} to ${r.recipients} ${r.recipients === 1 ? "fan" : "fans"}: "${m.text.slice(0, 60) || `${m.media.length} media`}"`, { accountId: account.account_id, severity: "important" });
  return r;
};
export const massCancelHandler: Handler = async (ctx) => {
  const account = await requireAccountAccess(ctx, "ofm.mass_message");
  const status = await cancelMass(account.user_id, account.account_id, ctx.params.massId ?? "");
  await recordEvent(account.user_id, ctx.user.id, "mass.cancelled", "cancelled a scheduled mass message", { accountId: account.account_id });
  return { status };
};
