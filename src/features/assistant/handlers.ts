// Assistant endpoints: plain functions (ctx) => data. src/app/api/**/route.ts wires them to URLs.
import "server-only";
import { after } from "next/server";
import { config } from "../../lib/config.ts";
import { safeEqual } from "../../lib/crypto.ts";
import { HttpError, must, parseBody, type Ctx, type Handler, type PublicHandler } from "../../lib/http.ts";
import { accessibleAccount, membershipOf, parsePermissions } from "../accounts/queries.ts";
import { assertMayReply, escalationReasons, requireAccountAccess, requireConnection } from "../accounts/service.ts";
import { purgeExpiredSessions, rateLimit } from "../auth/service.ts";
import { getFan, setAssigned, setFanMode } from "../inbox/queries.ts";
import { z } from "zod";
import { runListSyncs, runSpendFill } from "../creator/service.ts";
import { purgeOldData, requireFanId, runInboxPolls, runPaymentSteps, runRosterSteps, runSyncSteps } from "../inbox/service.ts";
import * as store from "./queries.ts";
import { ApproveBody, ReplyBody } from "./schema.ts";
import { checkLength, estimateCostUsd, fillFacts, previewReply, quickFacts, runAutoFacts, runWorkerTick, shadowReport, writeForFan, WRITE_TONES } from "./service.ts";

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
  if (fan) await assertAssigned(ctx.user.id, fan);
  if (item.source === "assistant" && fan?.mode === "human") throw new HttpError(409, "This fan was handed to a human; reply as a human instead.");
  await store.approveDraft(item.id, edited || null, ctx.user.id);
  return { ok: true };
};

export const rejectHandler: Handler = async (ctx) => {
  const item = await ownedItem(ctx);
  if (!["draft", "unknown", "failed"].includes(item.status)) throw new HttpError(409, `Cannot reject an item that is ${item.status}`);
  const fan = await getFan(item.account_id, item.fan_id);
  if (fan) await assertAssigned(ctx.user.id, fan);
  await store.rejectItem(item.id);
  return { ok: true };
};

async function assertAssigned(userId: number, fan: { assigned_user_id?: number | null }) {
  const member = await membershipOf(userId);
  const perms = member?.status === "active" ? parsePermissions(member.permissions) : null;
  const restricted = !!member && member.status === "active" && !perms?.includes("team.assign_creators") && !perms?.includes("workspace.all_creators");
  if (restricted && fan.assigned_user_id !== userId) throw new HttpError(404, "Not found");
}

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

export const escalationReasonsHandler: Handler = async (ctx) => {
  const account = await requireAccountAccess(ctx, ["izzy.setup_content", "izzy.chat_monitoring"]);
  return { days: 30, items: await escalationReasons(account.user_id, account.account_id) };
};

export const regenerateHandler: Handler = async (ctx) => {
  const account = await requireAccountAccess(ctx, "jazz.use");
  const fan = must(await getFan(account.account_id, requireFanId(ctx.params.fanId)));
  await assertAssigned(ctx.user.id, fan);
  if (fan.mode === "human") throw new HttpError(409, "This fan is with a human. Hand back to the AI first.");
  await store.scheduleReply(account.account_id, fan.fan_id, 0);
  return { ok: true };
};

export const replyHandler: Handler = async (ctx) => {
  const account = await requireAccountAccess(ctx, ["inbox.reply", "inbox.take_over"]);
  const fan = must(await getFan(account.account_id, requireFanId(ctx.params.fanId)));
  await assertAssigned(ctx.user.id, fan);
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
    await Promise.all([runWorkerTick(), runSyncSteps(), runInboxPolls(), runListSyncs(), runSpendFill(), runRosterSteps({ budgetMs: 45_000 }), runPaymentSteps({ budgetMs: 45_000 }), runAutoFacts()]); // a long import must not delay sends, so they run side by side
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
  await assertAssigned(ctx.user.id, fan);
  return fillFacts(account.account_id, fan.fan_id);
};

/** "Find notes in the chat" (no AI): rules over the fan's own sentences; free, so a chatter may press it too. */
export const quickFactsHandler: Handler = async (ctx) => {
  await rateLimit(`facts:${ctx.user.id}`, 20, 10 * 60 * 1000, "Too many tries. Wait a few minutes.");
  const account = await requireAccountAccess(ctx, "jazz.use");
  const fan = must(await getFan(account.account_id, requireFanId(ctx.params.fanId)));
  await assertAssigned(ctx.user.id, fan);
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
  await assertAssigned(ctx.user.id, fan);
  return writeForFan(account.account_id, fan.fan_id, parseBody(WriteBody, await ctx.json()));
};
