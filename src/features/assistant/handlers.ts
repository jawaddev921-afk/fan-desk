// Assistant endpoints: plain functions (ctx) => data. src/app/api/**/route.ts wires them to URLs.
import "server-only";
import { after } from "next/server";
import { AI_NAME } from "../../config/ai.ts";
import { config } from "../../lib/config.ts";
import { safeEqual } from "../../lib/crypto.ts";
import { HttpError, must, parseBody, type Ctx, type Handler, type PublicHandler } from "../../lib/http.ts";
import { accessibleAccount } from "../accounts/queries.ts";
import { assertMayReply, assertMayStartAuto, assertOwnChat, escalationReasons, recordEvent, requireAccountAccess, requireConnection, requirePermission, requireWriter } from "../accounts/service.ts";
import { purgeExpiredSessions, rateLimit } from "../auth/service.ts";
import { getFan, setAssigned, setChatAi, setChatMode, setFanMode } from "../inbox/queries.ts";
import { z } from "zod";
import { creatorEnabled, runListSyncs, runSpendFill } from "../creator/service.ts";
import { handBack, purgeOldData, requireFanId, runInboxPolls, runPaymentSteps, runRosterSteps, runSyncSteps } from "../inbox/service.ts";
import * as store from "./queries.ts";
import { ApproveBody, ReplyBody } from "./schema.ts";
import { checkLength, estimateCostUsd, OLD_CHAT_GAP_MS, fillFacts, previewReply, quickFacts, runAutoFacts, runSenderChecks, runWorkerTick, shadowReport, writeForFan, WRITE_TONES } from "./service.ts";

/** The outbox item named in the URL, only if its account belongs to the logged-in user or is assigned to them as a chatter. */
async function ownedItem(ctx: Ctx) {
  const id = ctx.params.id ?? "";
  if (!/^[0-9a-f-]{36}$/.test(id)) throw new HttpError(404, "Not found");
  const item = must(await store.getOutboxItem(id));
  must(await accessibleAccount(ctx.user.id, item.account_id, "outbox.approve"));
  return item;
}

export const approveHandler: Handler = async (ctx) => {
  const item = await ownedItem(ctx);
  if (item.status !== "draft") throw new HttpError(409, `Cannot approve an item that is ${item.status}`);
  const edited = (parseBody(ApproveBody, await ctx.json()).text ?? "").trim();
  checkLength(edited);
  const fan = await getFan(item.account_id, item.fan_id);
  if (fan) await assertOwnChat(ctx.user.id, fan.assigned_user_id);
  if (item.source === "assistant" && item.campaign !== "tip" && fan?.mode === "human") throw new HttpError(409, "This fan was handed to a person; write the reply yourself.");
  await store.approveDraft(item.id, edited || null, ctx.user.id);
  return { ok: true };
};

export const rejectHandler: Handler = async (ctx) => {
  const item = await ownedItem(ctx);
  if (!["draft", "unknown", "failed"].includes(item.status)) throw new HttpError(409, `Cannot reject an item that is ${item.status}`);
  const fan = await getFan(item.account_id, item.fan_id);
  if (fan) await assertOwnChat(ctx.user.id, fan.assigned_user_id);
  await store.rejectItem(item.id);
  return { ok: true };
};

export const usageHandler: Handler = async (ctx) => {
  const account = await requireAccountAccess(ctx, ["izzy.chat_monitoring", "izzy.setup_settings"]);
  const rows = await store.usageByModel(account.account_id, Date.now() - 30 * 24 * 60 * 60 * 1000);
  const total = rows.reduce((s, r) => s + estimateCostUsd(r.model, r.input, r.output), 0);
  return { days: 30, byModel: rows, estimatedCostUsd: Math.round(total * 10000) / 10000 };
};

export const shadowHandler: Handler = async (ctx) => {
  const account = await requireAccountAccess(ctx, ["izzy.chat_monitoring", "izzy.setup_settings"]);
  return { days: 30, ...(await shadowReport(account.account_id)) };
};

export const waitingChatsHandler: Handler = async (ctx) => {
  const account = await requireAccountAccess(ctx, "izzy.setup_settings");
  return store.waitingCounts(account.account_id);
};
/** Drafts for `count` fans who never got an answer, only when a person asks. Nothing is sent: a person approves each one. `days` 0 = however old. */
export const answerWaitingHandler: Handler = async (ctx) => {
  const { days, count } = parseBody(z.object({ days: z.union([z.literal(0), z.literal(30), z.literal(90)]), count: z.number().int().min(1).max(200) }), await ctx.json());
  const account = await requireAccountAccess(ctx, "izzy.setup_settings");
  if (account.ai_enabled !== 1 || !(await creatorEnabled(account.account_id))) throw new HttpError(409, `Switch "Handle chats with AI" on in the Creator tab first.`);
  await requireWriter(account.user_id);
  await store.startWaiting(account.account_id, days ? Date.now() - days * 24 * 60 * 60 * 1000 : 0, count, OLD_CHAT_GAP_MS);
  return store.waitingCounts(account.account_id);
};

export const escalationReasonsHandler: Handler = async (ctx) => {
  const account = await requireAccountAccess(ctx, ["izzy.setup_content", "izzy.chat_monitoring"]);
  return { days: 30, items: await escalationReasons(account.user_id, account.account_id) };
};

export const regenerateHandler: Handler = async (ctx) => {
  const account = await requireAccountAccess(ctx, "jazz.use");
  const fan = must(await getFan(account.account_id, requireFanId(ctx.params.fanId)));
  await assertOwnChat(ctx.user.id, fan.assigned_user_id);
  if (fan.mode === "human") throw new HttpError(409, `This fan is with a person. Hand the chat back to ${AI_NAME} first.`);
  await store.scheduleReply(account.account_id, fan.fan_id, 0);
  return { ok: true };
};

/** Jazz on or off for this one chat, and whether his replies there wait for a person (`sendMode`). On also works while the account's "Handle chats" is off; every other rule (draft mode, tips, big spenders) stays the same. */
export const chatJazzHandler: Handler = async (ctx) => {
  const { on, sendMode } = parseBody(z.object({ on: z.boolean(), sendMode: z.enum(["draft", "auto"]).optional() }), await ctx.json());
  const account = await requireAccountAccess(ctx);
  const fan = must(await getFan(account.account_id, requireFanId(ctx.params.fanId)));
  await assertOwnChat(ctx.user.id, fan.assigned_user_id);
  const accountOn = account.ai_enabled === 1;
  const isOn = !!fan.ai_on || (accountOn && !fan.sender); // another creator or a promotion: only when switched on for this chat
  if (!on) {
    await requirePermission(ctx.user.id, ["inbox.reply", "izzy.turn_off", "izzy.turn_on_escalated"]);
    await setChatAi(account.account_id, fan.fan_id, false);
    if (accountOn && !fan.sender && fan.mode === "assistant") await setFanMode(account.account_id, fan.fan_id, "human", "taken over from dashboard");
    if (fan.mode === "assistant" && isOn) await recordEvent(account.user_id, ctx.user.id, "jazz.off", `turned ${AI_NAME} off for ${fan.nickname || fan.name || fan.username || fan.fan_id}`, { accountId: account.account_id, fanId: fan.fan_id });
    return { ok: true };
  }
  if (!accountOn || sendMode) await requirePermission(ctx.user.id, "izzy.setup_settings"); // going past the account's off switch is a setting, not a hand-back
  if (fan.mode === "human") await requirePermission(ctx.user.id, "izzy.turn_on_escalated");
  if (!(await creatorEnabled(account.account_id))) throw new HttpError(409, `${AI_NAME} is switched off for this creator. Switch "${AI_NAME} on" on in the Creator tab first.`);
  await requireWriter(account.user_id);
  const current = fan.ai_mode ?? account.send_mode;
  await assertMayStartAuto(ctx.user.id, { on: isOn && !(fan.mode === "human" && sendMode), mode: current }, { on: true, mode: sendMode ?? current });
  if (!accountOn || fan.sender) await setChatAi(account.account_id, fan.fan_id, true);
  if (fan.mode === "human") await handBack(ctx.user.id, fan);
  if (sendMode) await setChatMode(account.account_id, fan.fan_id, sendMode === account.send_mode ? null : sendMode);
  const wasOff = fan.mode === "human" || !isOn;
  if (wasOff) await recordEvent(account.user_id, ctx.user.id, "jazz.on", `turned ${AI_NAME} on for ${fan.nickname || fan.name || fan.username || fan.fan_id}`, { accountId: account.account_id, fanId: fan.fan_id });
  const waiting = (await store.outboxOfFan(account.account_id, fan.fan_id)).some((o) => o.status === "draft");
  if (wasOff && !waiting) await store.scheduleReply(account.account_id, fan.fan_id, 0); // a fan who already waits is answered now, not after his next message
  return { ok: true };
};

export const replyHandler: Handler = async (ctx) => {
  const account = await requireAccountAccess(ctx, ["inbox.reply", "inbox.take_over"]);
  const fan = must(await getFan(account.account_id, requireFanId(ctx.params.fanId)));
  await assertOwnChat(ctx.user.id, fan.assigned_user_id);
  // Chatters answer chats. Someone who may only take a chat over answers it only once it is theirs.
  await assertMayReply(ctx.user.id, fan.assigned_user_id ?? null);
  const body = parseBody(ReplyBody, await ctx.json());
  const text = body.text.trim();
  if (!text && !body.media.length) throw new HttpError(400, "Write a message or attach media first.");
  if (body.price > 0 && !body.media.length) throw new HttpError(400, "A price needs media: attach a photo or video, or set the price to 0.");
  checkLength(text);
  await requireConnection(account.user_id);
  await setFanMode(account.account_id, fan.fan_id, "human", "replied from dashboard");
  if (fan.assigned_user_id == null) await setAssigned(account.account_id, fan.fan_id, ctx.user.id).catch(() => {});
  return { ok: true, id: await store.createOutboxItem(account.account_id, fan.fan_id, text, "human", "queued", null, ctx.user.id, { media: body.media, price: body.price }) };
};

/**
 * Called by the host's cron (vercel.json, hourly backup to the Railway worker): drafts and sends what is due, continues the imports that are running, and once an hour cleans up.
 * Vercel sends `Authorization: Bearer <CRON_SECRET>`. Without CRON_SECRET the endpoint does not exist.
 */
export const cronTickHandler: PublicHandler = async ({ req }) => {
  const secret = config.cronSecret;
  if (!secret) return new Response("not found", { status: 404 });
  if (!safeEqual(req.headers.get("authorization") ?? "", `Bearer ${secret}`)) return new Response("unauthorized", { status: 401 });
  const work = async () => {
    await Promise.all([runWorkerTick(), runSyncSteps(), runInboxPolls(), runListSyncs(), runSpendFill(), runRosterSteps({ budgetMs: 45_000 }), runPaymentSteps({ budgetMs: 45_000 }), runAutoFacts(), runSenderChecks()]); // a long import must not delay sends, so they run side by side
    if (new Date().getUTCMinutes() === 0) {
      await purgeExpiredSessions();
      await purgeOldData();
    }
  };
  // `?async=1` (an outside pinger such as cron-job.org, whose free plan waits 30 s): answer at once and go on working after the response.
  if (new URL(req.url).searchParams.get("async") === "1") {
    after(work);
    return { ok: true };
  }
  await work();
  return { ok: true };
};

/** "Try Jazz": the draft for a sample fan message. Limited per user because every call is a paid model call. */
export const previewHandler: Handler = async (ctx) => {
  const account = await requireAccountAccess(ctx, "izzy.setup_content");
  const { turns, followUp, instruction } = parseBody(z.object({ turns: z.array(z.object({ from: z.enum(["fan", "creator"]), text: z.string().trim().min(1).max(1000) })).min(1).max(20), followUp: z.boolean().optional(), instruction: z.string().trim().max(1000).optional() }).refine((b) => b.followUp || b.instruction || b.turns.at(-1)!.from === "fan", "The chat must end with a fan message"), await ctx.json());
  await rateLimit(`preview:${ctx.user.id}`, 20, 10 * 60 * 1000, "Too many tries. Wait a few minutes.");
  return previewReply(account.account_id, turns, followUp, instruction);
};

/** "Fill with AI" in a fan's Insights: a chatter may press it too (it uses the owner's Venice key). */
export const fillFactsHandler: Handler = async (ctx) => {
  await rateLimit(`facts:${ctx.user.id}`, 20, 10 * 60 * 1000, "Too many tries. Wait a few minutes.");
  const account = await requireAccountAccess(ctx, "jazz.use");
  const fan = must(await getFan(account.account_id, requireFanId(ctx.params.fanId)));
  await assertOwnChat(ctx.user.id, fan.assigned_user_id);
  return fillFacts(account.account_id, fan.fan_id);
};

/** "Find notes in the chat" (no AI): rules over the fan's own sentences; free, so a chatter may press it too. */
export const quickFactsHandler: Handler = async (ctx) => {
  await rateLimit(`facts:${ctx.user.id}`, 20, 10 * 60 * 1000, "Too many tries. Wait a few minutes.");
  const account = await requireAccountAccess(ctx, "jazz.use");
  const fan = must(await getFan(account.account_id, requireFanId(ctx.params.fanId)));
  await assertOwnChat(ctx.user.id, fan.assigned_user_id);
  return quickFacts(account.account_id, fan.fan_id);
};

const WriteBody = z.object({
  tones: z.array(z.string()).max(6).default([]).transform((t) => t.filter((x) => WRITE_TONES.includes(x))),
  explicitness: z.enum(["implicit", "neutral", "explicit"]).nullable().default(null),
  length: z.enum(["short", "medium", "long"]).nullable().default(null),
});

/** "Write with Jazz": a draft for the composer, steered by the "Make it more" choices. A chatter may use it too. */
export const writeHandler: Handler = async (ctx) => {
  await rateLimit(`write:${ctx.user.id}`, 30, 10 * 60 * 1000, "Too many tries. Wait a few minutes.");
  const account = await requireAccountAccess(ctx, "jazz.use");
  const fan = must(await getFan(account.account_id, requireFanId(ctx.params.fanId)));
  await assertOwnChat(ctx.user.id, fan.assigned_user_id);
  return writeForFan(account.account_id, fan.fan_id, parseBody(WriteBody, await ctx.json()));
};
