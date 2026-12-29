import "server-only";
import crypto from "node:crypto";
import { db } from "../../lib/db.ts";
import { NOT_A_FAN, startedOverAt } from "../inbox/queries.ts";

const DAY = 24 * 60 * 60 * 1000;

export type OutboxItem = {
  id: string;
  account_id: string;
  fan_id: string;
  text: string;
  source: string;
  status: string;
  of_message_id: string | null;
  /** The user (owner or chatter) who approved or wrote it; null for old rows and for drafts nobody has approved. */
  approved_by: number | null;
  error: string | null;
  attempts: number;
  next_attempt_at: number;
  created_at: number;
  updated_at: number;
  /** A reply with attachments: vault media ids and the pay-per-view price. */
  media: string[] | null;
  price: number | null;
  /** Set on a bump. "tip" = the thank-you after a payment: it may go to a fan who is with a person, every other bump may not. */
  campaign: "bump" | "tip" | null;
};

export async function createOutboxItem(
  accountId: string,
  fanId: string,
  text: string,
  source: "assistant" | "human",
  status: "draft" | "queued",
  error: string | null = null,
  approvedBy: number | null = null,
  extra: { media?: string[]; price?: number; delayMs?: number; decision?: "auto" | "draft"; campaign?: "bump" | "tip"; wouldAuto?: boolean } = {},
): Promise<string> {
  const id = crypto.randomUUID(); // also the provider's Idempotency-Key
  const now = Date.now();
  await db.run(
    `INSERT INTO outbox (id, account_id, fan_id, text, source, status, error, approved_by, created_at, updated_at, media, price, next_attempt_at, decision, campaign, would_auto)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?::jsonb, ?, ?, ?, ?, ?)`,
    [id, accountId, fanId, text, source, status, error, approvedBy, now, now, extra.media?.length ? JSON.stringify(extra.media) : null, extra.price && extra.price > 0 ? extra.price : null, now + (extra.delayMs ?? 0), extra.decision ?? null, extra.campaign ?? null, extra.wouldAuto == null ? null : extra.wouldAuto ? 1 : 0],
  );
  return id;
}

export const getOutboxItem = (id: string) => db.one<OutboxItem>("SELECT * FROM outbox WHERE id = ?", [id]);

export const outboxOfFan = (accountId: string, fanId: string) =>
  db.all<OutboxItem>("SELECT * FROM outbox WHERE account_id = ? AND fan_id = ? ORDER BY created_at DESC LIMIT 50", [accountId, fanId]);

/** Drafts and failed sends waiting for a person; with `holderId` only those in the chats this chatter holds. */
export async function pendingCount(accountId: string, holderId: number | null = null): Promise<number> {
  const mine = holderId === null ? "" : " AND EXISTS (SELECT 1 FROM fans f WHERE f.account_id = o.account_id AND f.fan_id = o.fan_id AND f.assigned_user_id = ?)";
  const row = await db.one<{ n: number }>(`SELECT COUNT(*) AS n FROM outbox o WHERE o.account_id = ? AND o.status IN ('draft','unknown','failed')${mine}`, holderId === null ? [accountId] : [accountId, holderId]);
  return row!.n;
}

export async function pendingByFan(accountId: string): Promise<Map<string, number>> {
  const rows = await db.all<{ fan_id: string; n: number }>(
    "SELECT fan_id, COUNT(*) AS n FROM outbox WHERE account_id = ? AND status IN ('draft','unknown','failed') GROUP BY fan_id",
    [accountId],
  );
  return new Map(rows.map((r) => [r.fan_id, r.n]));
}

export async function scheduleReply(accountId: string, fanId: string, delayMs: number): Promise<void> {
  await db.run(
    `INSERT INTO reply_jobs (account_id, fan_id, run_at) VALUES (?, ?, ?)
     ON CONFLICT (account_id, fan_id) DO UPDATE SET run_at = excluded.run_at, old_chat = false`,
    [accountId, fanId, Date.now() + delayMs],
  );
}

export async function delayReplyIfPending(accountId: string, fanId: string, delayMs: number): Promise<void> {
  await db.run("UPDATE reply_jobs SET run_at = ? WHERE account_id = ? AND fan_id = ?", [Date.now() + delayMs, accountId, fanId]);
}

// ---- scripts: where each chat is in one
export type ScriptRun = { account_id: string; fan_id: string; script_id: number; step: number; run_at: number | null; outbox_id: string | null; last_at: number; unpaid: number; done: boolean; event: string | null };

export const scriptRun = (accountId: string, fanId: string) => db.one<ScriptRun>("SELECT * FROM script_runs WHERE account_id = ? AND fan_id = ?", [accountId, fanId]);
export const saveScriptRun = (r: ScriptRun) =>
  db.run(
    `INSERT INTO script_runs (account_id, fan_id, script_id, step, run_at, outbox_id, last_at, unpaid, done, event) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT (account_id, fan_id) DO UPDATE SET script_id = excluded.script_id, step = excluded.step, run_at = excluded.run_at, outbox_id = excluded.outbox_id, last_at = excluded.last_at, unpaid = excluded.unpaid, done = excluded.done, event = excluded.event`,
    [r.account_id, r.fan_id, r.script_id, r.step, r.run_at, r.outbox_id, r.last_at, r.unpaid, r.done, r.event],
  );
export const endScript = (accountId: string, fanId: string) => db.run("DELETE FROM script_runs WHERE account_id = ? AND fan_id = ?", [accountId, fanId]);
export const scriptStepAt = (accountId: string, fanId: string, at: number) => db.run("UPDATE script_runs SET run_at = ? WHERE account_id = ? AND fan_id = ?", [at, accountId, fanId]);
/** Claims the timed steps that are due: they move on a few minutes, so two workers never take the same one and a worker that dies loses none. */
export const dueScriptRuns = () =>
  db.all<ScriptRun>(
    `UPDATE script_runs SET run_at = ? WHERE (account_id, fan_id) IN (SELECT account_id, fan_id FROM script_runs WHERE run_at <= ? AND NOT done ORDER BY run_at LIMIT 4 FOR UPDATE SKIP LOCKED) RETURNING *`,
    [Date.now() + 5 * 60_000, Date.now()],
  );
/** The scripts this fan has been through, with the time of the last step. */
export const scriptsTaken = async (accountId: string, fanId: string) =>
  new Map((await db.all<{ script_id: number; at: number }>("SELECT script_id, at FROM script_taken WHERE account_id = ? AND fan_id = ?", [accountId, fanId])).map((r) => [r.script_id, r.at]));
export const takeScript = (accountId: string, fanId: string, scriptId: number) =>
  db.run("INSERT INTO script_taken (account_id, fan_id, script_id, at) VALUES (?, ?, ?, ?) ON CONFLICT (account_id, fan_id, script_id) DO UPDATE SET at = excluded.at", [accountId, fanId, scriptId, Date.now()]);
/** Every script may reach this fan again (to try one out twice on a test chat). */
export async function resetScripts(accountId: string, fanId: string): Promise<void> {
  await endScript(accountId, fanId);
  await db.run("DELETE FROM script_taken WHERE account_id = ? AND fan_id = ?", [accountId, fanId]);
}
export const isScriptStep = async (outboxId: string) => !!(await db.one("SELECT 1 AS x FROM script_runs WHERE outbox_id = ?", [outboxId]));

/** The thank-you of a script that starts on a tip or a purchase: the payment put him with a person, and this one step (the first) may still go out. */
export const isThanksStep = async (outboxId: string) => !!(await db.one("SELECT 1 AS x FROM script_runs WHERE outbox_id = ? AND event IN ('tip', 'buy') AND step <= 1", [outboxId]));
/** Whether a script may write to a fan who did not write first: nothing of ours waits for him, nothing was said for `gapMs`, and no bump or script reached him within `cooldownMs`. */
export const mayWriteFirst = async (accountId: string, fanId: string, gapMs: number, cooldownMs: number): Promise<boolean> => {
  const now = Date.now();
  return !(await db.one(
    `SELECT 1 AS x WHERE EXISTS (SELECT 1 FROM outbox WHERE account_id = ? AND fan_id = ? AND (status IN ('draft', 'queued', 'sending') OR (campaign IS NOT NULL AND status <> 'rejected' AND created_at > ?)))
       OR EXISTS (SELECT 1 FROM messages WHERE account_id = ? AND fan_id = ? AND source <> 'system' AND created_at > ?)
       OR EXISTS (SELECT 1 FROM script_taken WHERE account_id = ? AND fan_id = ? AND at > ?)`,
    [accountId, fanId, now - cooldownMs, accountId, fanId, now - gapMs, accountId, fanId, now - cooldownMs],
  ));
};
/** Chat fans whose subscription ran out in the last day, of accounts with a live script for that, and not looked at yet. `key` marks one as looked at. */
export const freshlyExpired = (now: number, limit: number) =>
  db.all<{ account_id: string; fan_id: string; user_id: number; username: string | null; name: string | null; subscribed_at: number | null; key: string }>(
    `SELECT f.account_id, f.fan_id, a.user_id, f.username, f.name, f.subscribed_at, k.key FROM fans f JOIN accounts a ON a.account_id = f.account_id
     CROSS JOIN LATERAL (SELECT 'expired:' || f.account_id || ':' || f.fan_id || ':' || f.expires_at AS key) k
     WHERE f.has_chat AND f.mode = 'assistant' AND f.expires_at > ? AND f.expires_at <= ? AND (a.ai_enabled = 1 OR f.ai_on)
       AND EXISTS (SELECT 1 FROM creator_items i WHERE i.account_id = f.account_id AND i.kind = 'script' AND i.live = 1 AND i.data->>'startsOn' = 'expire')
       AND NOT EXISTS (SELECT 1 FROM events e WHERE e.user_id = a.user_id AND e.idempotency_key = k.key)
     ORDER BY f.expires_at DESC LIMIT ?`,
    [now - DAY, now, limit],
  );

/** The fan went to a human: forget the pending reply and the running script, and reject the AI's unsent drafts. */
export async function cancelAssistantWork(accountId: string, fanId: string): Promise<void> {
  await endScript(accountId, fanId);
  await db.run("DELETE FROM reply_jobs WHERE account_id = ? AND fan_id = ?", [accountId, fanId]);
  await db.run(
    "UPDATE outbox SET status = 'rejected', error = 'fan handed to human', updated_at = ? WHERE account_id = ? AND fan_id = ? AND source = 'assistant' AND status IN ('draft','queued')",
    [Date.now(), accountId, fanId],
  );
}

/** Takes back what Jazz drafted to another creator or a promotion, unless a person approved it or switched her on for that chat. */
export const dropDraftsToCreators = () =>
  db.run(
    `UPDATE outbox o SET status = 'rejected', error = 'not a fan: another creator or a promotion', updated_at = ? FROM fans f
     WHERE o.source = 'assistant' AND o.approved_by IS NULL AND o.status IN ('draft', 'queued') AND f.account_id = o.account_id AND f.fan_id = o.fan_id AND NOT f.ai_on AND ${NOT_A_FAN}`,
    [Date.now()],
  );

/** The fan wrote: a bump that still waits (for its moment or for a person) makes no sense any more. */
export async function dropBumps(accountId: string, fanId: string): Promise<void> {
  await db.run("UPDATE outbox SET status = 'rejected', error = 'the fan wrote first', updated_at = ? WHERE account_id = ? AND fan_id = ? AND campaign IS NOT NULL AND status IN ('draft','queued') AND approved_by IS NULL", [Date.now(), accountId, fanId]);
}

const REPLACED = "a newer draft took its place";
/** Jazz answered again, from the whole chat: the reply drafts that still wait are out of date. A draft with a set the fan asked for stays, unless the new one brings a set itself. */
export async function dropOlderDrafts(accountId: string, fanId: string, newId: string, withSet: boolean): Promise<void> {
  await db.run(
    `UPDATE outbox SET status = 'rejected', error = '${REPLACED}', updated_at = ? WHERE account_id = ? AND fan_id = ? AND id <> ? AND source = 'assistant' AND campaign IS NULL AND (status = 'draft' OR (status = 'queued' AND approved_by IS NULL AND attempts = 0 AND updated_at > created_at))${withSet ? "" : " AND media IS NULL"}`,
    [Date.now(), accountId, fanId, newId],
  );
}

/** The provider key was removed: nothing for these accounts may be sent any more. */
export async function cancelAllWork(accountId: string): Promise<void> {
  await db.run("DELETE FROM script_runs WHERE account_id = ?", [accountId]);
  await db.run("DELETE FROM reply_jobs WHERE account_id = ?", [accountId]);
  await db.run("UPDATE outbox SET status = 'rejected', error = 'key removed', updated_at = ? WHERE account_id = ? AND status IN ('draft','queued')", [Date.now(), accountId]);
}

/** The key was removed: forget the account's drafts, sends and usage too. */
export async function deleteAccountAssistantData(accountId: string): Promise<void> {
  await db.run("DELETE FROM reply_jobs WHERE account_id = ?", [accountId]);
  await db.run("DELETE FROM outbox WHERE account_id = ?", [accountId]);
  await db.run("DELETE FROM usage WHERE account_id = ?", [accountId]);
}

/** The drafts auto-send may take over: every waiting reply, however old, in chats Jazz answers on auto now, newest first. One whose reason is a problem to fix (a wrong price, a set to attach) stays; that he wrote long ago is not one. */
export const draftsForAuto = (accountId: string) =>
  db.all<{ id: string; fan_id: string }>(
    `SELECT o.id, o.fan_id FROM outbox o JOIN fans f ON f.account_id = o.account_id AND f.fan_id = o.fan_id JOIN accounts a ON a.account_id = o.account_id
     WHERE o.account_id = ? AND o.status = 'draft' AND o.source = 'assistant' AND o.campaign IS NULL AND (o.error IS NULL OR o.error LIKE 'Auto-send %' OR o.error LIKE 'Old chat: %' OR o.error LIKE 'He wrote % hours ago.%')
       AND f.mode = 'assistant' AND COALESCE(f.ai_mode, a.send_mode) = 'auto' AND a.auto_paused_at IS NULL ORDER BY o.created_at DESC`,
    [accountId],
  );
export const queueDraft = (id: string, delayMs: number) =>
  db.run("UPDATE outbox SET status = 'queued', decision = 'auto', guard = NULL, error = NULL, next_attempt_at = ?, updated_at = ? WHERE id = ? AND status = 'draft'", [Date.now() + delayMs, Date.now(), id]);

export async function approveDraft(id: string, editedText: string | null, approvedBy: number): Promise<void> {
  await db.run("UPDATE outbox SET status = 'queued', draft_text = text, text = COALESCE(?, text), error = NULL, approved_by = ?, updated_at = ? WHERE id = ?", [editedText, approvedBy, Date.now(), id]);
}

export async function rejectItem(id: string): Promise<void> {
  await db.run("UPDATE outbox SET status = 'rejected', updated_at = ? WHERE id = ?", [Date.now(), id]);
}

export async function recordUsage(accountId: string, model: string, input: number, output: number): Promise<void> {
  await db.run("INSERT INTO usage (account_id, at, model, input_tokens, output_tokens) VALUES (?, ?, ?, ?, ?)", [accountId, Date.now(), model, input, output]);
}

export const usageByModel = (accountId: string, since: number) =>
  db.all<{ model: string; calls: number; input: number; output: number }>(
    "SELECT model, COUNT(*) AS calls, SUM(input_tokens) AS input, SUM(output_tokens) AS output FROM usage WHERE account_id = ? AND at > ? GROUP BY model",
    [accountId, since],
  );

/** True if a message sent from the account is one of ours (same OnlyFans id, or same text just now; OnlyFans gives line breaks back doubled, so spaces do not count). */
export async function isOurMessage(accountId: string, fanId: string, msgId: string | null, text: string): Promise<boolean> {
  const row = await db.one(
    `SELECT 1 FROM outbox WHERE account_id = ? AND fan_id = ?
       AND ((of_message_id IS NOT NULL AND of_message_id = ?)
         OR (status IN ('queued','sending','sent','unknown') AND regexp_replace(text, '\\s+', ' ', 'g') = ? AND updated_at > ?))`,
    [accountId, fanId, msgId, text.replace(/\s+/g, " "), Date.now() - 10 * 60 * 1000],
  );
  return !!row;
}

export async function recentAssistantReplies(accountId: string, fanId: string, since: number): Promise<number> {
  const row = await db.one<{ n: number }>(
    "SELECT COUNT(*) AS n FROM outbox WHERE account_id = ? AND fan_id = ? AND source = 'assistant' AND created_at > ? AND status != 'rejected'",
    [accountId, fanId, Math.max(since, await startedOverAt(accountId, fanId))],
  );
  return row!.n;
}

/** Claims up to 4 due reply jobs in one statement (SKIP LOCKED: two workers never take the same one). */
export const dueReplyJobs = () =>
  db.all<{ account_id: string; fan_id: string; old_chat: boolean }>(
    `WITH due AS (SELECT account_id, fan_id FROM reply_jobs WHERE run_at <= ? ORDER BY run_at LIMIT 4 FOR UPDATE SKIP LOCKED)
     DELETE FROM reply_jobs j USING due WHERE j.account_id = due.account_id AND j.fan_id = due.fan_id
     RETURNING j.account_id, j.fan_id, j.old_chat`,
    [Date.now()],
  );

// ---- waiting chats: his message is the last one and Jazz never answered it, because he wrote before she was on
/** With Jazz, a fan (not a creator or promotion), subscription not over, no draft since (also not a rejected one), no reply on its way, not picked before for this message. */
const WAITING = `FROM fans f JOIN LATERAL (SELECT m.direction, m.created_at FROM messages m WHERE m.account_id = f.account_id AND m.fan_id = f.fan_id AND m.source <> 'system' ORDER BY m.created_at DESC, m.id DESC LIMIT 1) last ON true
  WHERE f.account_id = ? AND f.has_chat AND f.last_message_at IS NOT NULL AND f.mode = 'assistant' AND last.direction = 'in' AND (f.expires_at IS NULL OR f.expires_at > ?) AND COALESCE(f.catch_up_at, 0) < last.created_at AND NOT ${NOT_A_FAN}
    AND NOT EXISTS (SELECT 1 FROM outbox o WHERE o.account_id = f.account_id AND o.fan_id = f.fan_id AND (o.status IN ('draft', 'queued', 'sending') OR o.created_at >= last.created_at))
    AND NOT EXISTS (SELECT 1 FROM reply_jobs j WHERE j.account_id = f.account_id AND j.fan_id = f.fan_id)`;
/** How many wait, by the age of his message, and how many of the last batch Jazz still has to write. */
export async function waitingCounts(accountId: string, now = Date.now()) {
  const [n, left] = await Promise.all([
    db.one<{ d30: number; d90: number; all: number; paid: number }>(
      `SELECT COUNT(*) FILTER (WHERE last.created_at > ?) AS d30, COUNT(*) FILTER (WHERE last.created_at > ?) AS d90, COUNT(*) AS "all", COUNT(*) FILTER (WHERE f.total_spend > 0) AS paid ${WAITING}`,
      [now - 30 * DAY, now - 90 * DAY, accountId, now],
    ),
    waitingLeft(accountId),
  ]);
  return { ...n!, left };
}
/** Picks the next `count` of them who wrote after `since`, whoever spent most first, one every `gapMs` behind those already in the line: the model and OnlyFans are asked slowly. */
export async function startWaiting(accountId: string, since: number, count: number, gapMs: number, now = Date.now()): Promise<number> {
  const picked = await db.all<{ fan_id: string }>(
    `WITH next AS (SELECT f.fan_id, row_number() OVER (ORDER BY f.total_spend DESC NULLS LAST, last.created_at DESC) - 1 AS nr ${WAITING} AND last.created_at > ? ORDER BY nr LIMIT ?),
          marked AS (UPDATE fans SET catch_up_at = ? FROM next WHERE fans.account_id = ? AND fans.fan_id = next.fan_id)
     INSERT INTO reply_jobs (account_id, fan_id, run_at, old_chat) SELECT ?::text, fan_id, ?::bigint + (nr + (SELECT COUNT(*) FROM reply_jobs l WHERE l.account_id = ? AND l.old_chat)) * ?::bigint, true FROM next ON CONFLICT (account_id, fan_id) DO NOTHING RETURNING fan_id`,
    [accountId, now, since, count, now, accountId, accountId, now, accountId, gapMs],
  );
  return picked.length;
}
const waitingLeft = async (accountId: string) => (await db.one<{ n: number }>("SELECT COUNT(*) AS n FROM reply_jobs WHERE account_id = ? AND old_chat", [accountId]))!.n;
/** Handle chats went off: the line stops, and whoever stood in it waits again. */
export async function stopWaiting(accountId: string): Promise<void> {
  await db.run("WITH gone AS (DELETE FROM reply_jobs WHERE account_id = ? AND old_chat RETURNING fan_id) UPDATE fans SET catch_up_at = NULL FROM gone WHERE fans.account_id = ? AND fans.fan_id = gone.fan_id", [accountId, accountId]);
}
/** Jazz could not write this one now: he is tried again after `waitMs`. `everyone` = the service asks to slow down, so the whole line waits and fans who write now keep the room. False = in the line for a day already. */
export async function retryWaiting(accountId: string, fanId: string, waitMs: number, everyone: boolean, now = Date.now()): Promise<boolean> {
  if (!(await db.one("SELECT 1 AS x FROM fans WHERE account_id = ? AND fan_id = ? AND catch_up_at > ?", [accountId, fanId, now - DAY]))) return false;
  if (everyone) await db.run("UPDATE reply_jobs SET run_at = run_at + ? WHERE account_id = ? AND old_chat", [waitMs, accountId]);
  await db.run("INSERT INTO reply_jobs (account_id, fan_id, run_at, old_chat) VALUES (?, ?, ?, true) ON CONFLICT (account_id, fan_id) DO NOTHING", [accountId, fanId, now + waitMs]);
  return true;
}
/** Jazz could not write this one: the next batch may take him again. */
export const releaseWaiting = (accountId: string, fanId: string) => db.run("UPDATE fans SET catch_up_at = NULL WHERE account_id = ? AND fan_id = ?", [accountId, fanId]);

/** Jazz starts (a time) or stops (null) writing in this chat. */
export const setWriting = (accountId: string, fanId: string, at: number | null) => db.run("UPDATE fans SET jazz_started_at = ? WHERE account_id = ? AND fan_id = ?", [at, accountId, fanId]);
/** A reply is waiting to be written, or being written since `since` at the earliest (older = the worker died on it). */
export const replyComing = async (accountId: string, fanId: string, since: number) =>
  !!(await db.one("SELECT 1 AS x FROM reply_jobs WHERE account_id = ? AND fan_id = ? AND NOT old_chat UNION ALL SELECT 1 FROM fans WHERE account_id = ? AND fan_id = ? AND jazz_started_at > ? LIMIT 1", [accountId, fanId, accountId, fanId, since]));

/** Claims up to 10 sends that are due: they become 'sending' in the same statement, so two overlapping workers never send the same one. */
export const claimQueued = () =>
  db.all<OutboxItem>(
    `UPDATE outbox SET status = 'sending', updated_at = ? WHERE id IN (
       SELECT id FROM outbox WHERE status = 'queued' AND next_attempt_at <= ? ORDER BY created_at LIMIT 10 FOR UPDATE SKIP LOCKED)
     RETURNING *`,
    [Date.now(), Date.now()],
  );

/** A send claimed long ago and never finished (the worker died): we cannot know if it went out, so it is 'unknown' and never resent by itself. */
export async function markStuckSendsUnknown(olderThanMs: number): Promise<void> {
  await db.run("UPDATE outbox SET status = 'unknown', error = 'the worker stopped while sending; check OnlyFans before resending', updated_at = ? WHERE status = 'sending' AND updated_at < ?", [
    Date.now(),
    Date.now() - olderThanMs,
  ]);
}

export async function markSent(id: string, messageId: string | null): Promise<void> {
  await db.run("UPDATE outbox SET status = 'sent', of_message_id = ?, error = NULL, updated_at = ? WHERE id = ?", [messageId, Date.now(), id]);
}

/** The guard stopped an unapproved send: it goes back to the drafts, with the reason, for a person to decide. */
export async function markDraft(id: string, guard: string): Promise<void> {
  await db.run("UPDATE outbox SET status = 'draft', decision = 'draft', guard = ?, error = ?, updated_at = ? WHERE id = ?", [guard, guard, Date.now(), id]);
}

/** Messages that went out on their own (nobody approved them) since this time: the daily limit counts these, replies and bumps apart. `waiting` adds the ones on their way. */
export async function autoSentSince(accountId: string, since: number, bumps: boolean, waiting = false): Promise<number> {
  const row = await db.one<{ n: number }>(
    `SELECT COUNT(*) AS n FROM outbox WHERE account_id = ? AND source = 'assistant' AND approved_by IS NULL AND (campaign IS NOT NULL) = ?
       AND ((status = 'sent' AND updated_at > ?) OR (? AND status IN ('queued','sending')))`,
    [accountId, bumps, since, waiting],
  );
  return row!.n;
}

/** Sends of this account that went wrong since this time (failed, unknown, or waiting for a retry): the circuit breaker counts these. */
export async function recentSendTrouble(accountId: string, since: number): Promise<number> {
  const row = await db.one<{ n: number }>(
    // OnlyFans refuses a message to a fan whose subscription ended (unless she follows him), or who left or closed his chat: that says nothing about the connection
    `SELECT COUNT(*) AS n FROM outbox o WHERE account_id = ? AND updated_at > ? AND (status IN ('failed', 'unknown') OR (status = 'queued' AND attempts > 0))
       AND NOT (status = 'failed' AND EXISTS (SELECT 1 FROM fans f WHERE f.account_id = o.account_id AND f.fan_id = o.fan_id AND f.expires_at < ?))
       AND NOT (status = 'failed' AND COALESCE(error, '') LIKE '%Cannot send message to this user%')`,
    [accountId, since, Date.now()],
  );
  return row!.n;
}

/** One more failed attempt: the item goes back to 'queued' to be tried again, or is marked failed after the 8th. */
export async function markRetry(item: OutboxItem, error: string, retryAfterMs: number): Promise<void> {
  const now = Date.now();
  await db.run(
    `UPDATE outbox SET attempts = attempts + 1, error = ?, next_attempt_at = ?, updated_at = ?,
       status = CASE WHEN attempts + 1 >= 8 THEN 'failed' ELSE 'queued' END WHERE id = ?`,
    [error, now + retryAfterMs, now, item.id],
  );
}

export async function markStatus(id: string, status: "unknown" | "failed" | "rejected", error: string | null): Promise<void> {
  await db.run("UPDATE outbox SET status = ?, error = ?, updated_at = ? WHERE id = ?", [status, error, Date.now(), id]);
}

// ---- chats waiting for a person
export type WaitingChat = { account_id: string; fan_id: string; owner_id: number; since: number; who: string; assigned_user_id: number | null };

/**
 * Chats whose newest message is the fan's and unanswered for at least `minWaitMs` (but not older than `maxAgeMs`), where a person has to answer:
 * the fan is with a person, a draft waits for approval, or the account's AI is off. A promotion from another creator needs no answer.
 */
export const waitingChats = (now: number, minWaitMs: number, maxAgeMs: number) =>
  db.all<WaitingChat>(
    `SELECT f.account_id, f.fan_id, a.user_id AS owner_id, f.last_message_at AS since, f.assigned_user_id, COALESCE(NULLIF(f.nickname, ''), NULLIF(f.name, ''), f.username, f.fan_id) AS who
     FROM fans f JOIN accounts a ON a.account_id = f.account_id
     WHERE f.last_message_at IS NOT NULL AND f.last_message_at <= ? AND f.last_message_at > ?
       AND COALESCE((SELECT m.direction FROM messages m WHERE m.account_id = f.account_id AND m.fan_id = f.fan_id ORDER BY m.created_at DESC, m.id DESC LIMIT 1), 'out') = 'in'
       AND (f.mode = 'human' OR (a.ai_enabled = 0 AND NOT f.ai_on) OR EXISTS (SELECT 1 FROM outbox o WHERE o.account_id = f.account_id AND o.fan_id = f.fan_id AND o.status = 'draft'))
       AND (f.ai_on OR NOT ${NOT_A_FAN})
     ORDER BY f.last_message_at LIMIT 500`,
    [now - minWaitMs, now - maxAgeMs],
  );

// ---- bumps
/** Bump drafts nobody has dealt with yet: no new ones while too many wait. */
export async function pendingBumpDrafts(accountId: string): Promise<number> {
  const row = await db.one<{ n: number }>("SELECT COUNT(*) AS n FROM outbox WHERE account_id = ? AND campaign IS NOT NULL AND status = 'draft'", [accountId]);
  return Number(row?.n ?? 0);
}

type BumpText = { message: string; onlyLists?: number[]; neverLists?: number[] };
type BumpRules = { gapMs: number; cooldownMs: number; minDays: number | null; maxDays: number | null; excludeLists: number[] };
/** Who is asked about: the one fan who just did something (`paid`: he is with a person because of it), or every fan whose chat went quiet, but not longer ago than `quietMaxMs`. */
type BumpWho = { fanId: string; paid?: boolean } | { quietMaxMs: number; limit: number };

/**
 * The fans who may get this bump now, with their text (`{name}` filled in), the most recently active first. Every rule about who may be bumped is here:
 * with Jazz and not with a person, subscription still running, not a new/old/listed fan the account excludes, nothing said on either side for the account's gap,
 * nothing of ours waiting or on its way, no bump within the cooldown, and never the same words twice. A quiet chat must also end with our message: a fan who waits for an answer needs one, not a bump.
 */
export const fansToBump = (accountId: string, b: BumpText, r: BumpRules, now: number, who: BumpWho) => {
  const text = "replace(?, '{name}', COALESCE(NULLIF(btrim(f.name), ''), 'babe'))";
  const [scope, params] = "fanId" in who
    ? ["AND f.fan_id = ? AND (f.mode = 'assistant' OR ?) AND (last.created_at IS NULL OR last.created_at <= ?) LIMIT 1", [who.fanId, !!who.paid, now - r.gapMs]]
    : ["AND f.has_chat AND f.mode = 'assistant' AND last.direction = 'out' AND last.created_at <= ? AND last.created_at > ? ORDER BY last.created_at DESC LIMIT ?", [now - r.gapMs, now - who.quietMaxMs, who.limit]];
  return db.all<{ fan_id: string; text: string }>(
    `SELECT f.fan_id, ${text} AS text FROM fans f
     LEFT JOIN LATERAL (SELECT m.direction, m.created_at FROM messages m WHERE m.account_id = f.account_id AND m.fan_id = f.fan_id AND m.source <> 'system' ORDER BY m.created_at DESC, m.id DESC LIMIT 1) last ON true
     WHERE f.account_id = ? AND (f.expires_at IS NULL OR f.expires_at > ?) AND NOT ${NOT_A_FAN}
       AND (f.subscribed_at IS NULL OR (f.subscribed_at <= ? AND f.subscribed_at >= ?))
       AND NOT EXISTS (SELECT 1 FROM creator_list_members m WHERE m.fan_id = f.fan_id AND m.list_id = ANY(?::int[]))
       AND (cardinality(?::int[]) = 0 OR EXISTS (SELECT 1 FROM creator_list_members m WHERE m.fan_id = f.fan_id AND m.list_id = ANY(?::int[])))
       AND NOT EXISTS (SELECT 1 FROM outbox o WHERE o.account_id = f.account_id AND o.fan_id = f.fan_id
         AND NOT (o.status = 'rejected' AND COALESCE(o.error, '') IN ('fan handed to human', 'the fan wrote first')) -- dropped by us before he saw it
         AND (o.status IN ('draft', 'queued', 'sending') OR ${text} IN (o.text, o.draft_text) OR (o.campaign IS NOT NULL AND o.created_at > ?) OR (o.status <> 'rejected' AND o.created_at > ?)))
       ${scope}`,
    [
      b.message, accountId, now,
      r.minDays == null ? now : now - r.minDays * DAY, r.maxDays == null ? 0 : now - r.maxDays * DAY,
      [...r.excludeLists, ...(b.neverLists ?? [])], b.onlyLists ?? [], b.onlyLists ?? [],
      b.message, now - r.cooldownMs, now - r.gapMs, ...params,
    ],
  );
};

/** Shadow mode: how Jazz's drafts fared. Of the drafts written since `since` (account in draft mode), how many the auto-send checks would have let go, and what the team did with those. */
export async function shadowCounts(accountId: string, since: number) {
  const r = await db.one<{ drafts: number; would: number; same: number; edited: number; rejected: number; open: number }>(
    `SELECT COUNT(*) AS drafts,
       COUNT(*) FILTER (WHERE would_auto = 1) AS would,
       COUNT(*) FILTER (WHERE would_auto = 1 AND approved_by IS NOT NULL AND draft_text = text) AS same,
       COUNT(*) FILTER (WHERE would_auto = 1 AND approved_by IS NOT NULL AND draft_text <> text) AS edited,
       COUNT(*) FILTER (WHERE would_auto = 1 AND status = 'rejected' AND COALESCE(error, '') <> '${REPLACED}') AS rejected,
       COUNT(*) FILTER (WHERE would_auto = 1 AND status = 'draft') AS open
     FROM outbox WHERE account_id = ? AND source = 'assistant' AND would_auto IS NOT NULL AND created_at > ?`,
    [accountId, since],
  );
  return { drafts: Number(r?.drafts ?? 0), would: Number(r?.would ?? 0), same: Number(r?.same ?? 0), edited: Number(r?.edited ?? 0), rejected: Number(r?.rejected ?? 0), open: Number(r?.open ?? 0) };
}

// ---- notes found by themselves (migration 053)
/** Chats whose fan wrote since the free rules last read them, newest first. */
export const fansForQuickFacts = (limit: number) =>
  db.all<{ account_id: string; fan_id: string }>(
    "SELECT account_id, fan_id FROM fans WHERE has_chat AND last_message_at IS NOT NULL AND last_message_at > COALESCE(facts_at, 0) ORDER BY last_message_at DESC LIMIT ?",
    [limit],
  );
export const markQuickFacts = (accountId: string, fanId: string) => db.run("UPDATE fans SET facts_at = ? WHERE account_id = ? AND fan_id = ?", [Date.now(), accountId, fanId]);
/** Chats of accounts with Jazz on and an AI key, whose fan wrote after `activeSince` and since the AI last read them, and not in the last `everyMs`. Not other creators and promotions: Jazz does not answer them. */
export const fansForAiFacts = (activeSince: number, everyMs: number, limit: number) =>
  db.all<{ account_id: string; fan_id: string }>(
    `SELECT f.account_id, f.fan_id FROM fans f JOIN accounts a ON a.account_id = f.account_id
     WHERE a.ai_enabled = 1 AND EXISTS (SELECT 1 FROM ai_keys k WHERE k.user_id = a.user_id) AND f.has_chat AND f.last_message_at > ? AND f.last_message_at > COALESCE(f.ai_facts_at, 0) AND COALESCE(f.ai_facts_at, 0) < ? AND (f.ai_on OR NOT ${NOT_A_FAN})
     ORDER BY f.last_message_at DESC LIMIT ?`,
    [activeSince, Date.now() - everyMs, limit],
  );
export const markAiFacts = (accountId: string, fanId: string) => db.run("UPDATE fans SET ai_facts_at = ? WHERE account_id = ? AND fan_id = ?", [Date.now(), accountId, fanId]);
