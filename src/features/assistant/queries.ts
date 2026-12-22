import "server-only";
import crypto from "node:crypto";
import { db } from "../../lib/db.ts";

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
};

export async function createOutboxItem(
  accountId: string,
  fanId: string,
  text: string,
  source: "assistant" | "human",
  status: "draft" | "queued",
  error: string | null = null,
  approvedBy: number | null = null,
  extra: { media?: string[]; price?: number; delayMs?: number; decision?: "auto" | "draft"; campaign?: "bump"; wouldAuto?: boolean } = {},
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

/** Drafts and failed sends waiting for a person. */
export async function pendingCount(accountId: string): Promise<number> {
  const row = await db.one<{ n: number }>("SELECT COUNT(*) AS n FROM outbox WHERE account_id = ? AND status IN ('draft','unknown','failed')", [accountId]);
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
     ON CONFLICT (account_id, fan_id) DO UPDATE SET run_at = excluded.run_at`,
    [accountId, fanId, Date.now() + delayMs],
  );
}

export async function delayReplyIfPending(accountId: string, fanId: string, delayMs: number): Promise<void> {
  await db.run("UPDATE reply_jobs SET run_at = ? WHERE account_id = ? AND fan_id = ?", [Date.now() + delayMs, accountId, fanId]);
}

/** The fan went to a human: forget the pending reply and reject the AI's unsent drafts. */
export async function cancelAssistantWork(accountId: string, fanId: string): Promise<void> {
  await db.run("DELETE FROM reply_jobs WHERE account_id = ? AND fan_id = ?", [accountId, fanId]);
  await db.run(
    "UPDATE outbox SET status = 'rejected', error = 'fan handed to human', updated_at = ? WHERE account_id = ? AND fan_id = ? AND source = 'assistant' AND status IN ('draft','queued')",
    [Date.now(), accountId, fanId],
  );
}

/** The provider key was removed: nothing for these accounts may be sent any more. */
export async function cancelAllWork(accountId: string): Promise<void> {
  await db.run("DELETE FROM reply_jobs WHERE account_id = ?", [accountId]);
  await db.run("UPDATE outbox SET status = 'rejected', error = 'key removed', updated_at = ? WHERE account_id = ? AND status IN ('draft','queued')", [Date.now(), accountId]);
}

/** The key was removed: forget the account's drafts, sends and usage too. */
export async function deleteAccountAssistantData(accountId: string): Promise<void> {
  await db.run("DELETE FROM reply_jobs WHERE account_id = ?", [accountId]);
  await db.run("DELETE FROM outbox WHERE account_id = ?", [accountId]);
  await db.run("DELETE FROM usage WHERE account_id = ?", [accountId]);
}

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

/** True if a message sent from the account is one of ours (same OnlyFans id, or same text just now). */
export async function isOurMessage(accountId: string, fanId: string, msgId: string | null, text: string): Promise<boolean> {
  const row = await db.one(
    `SELECT 1 FROM outbox WHERE account_id = ? AND fan_id = ?
       AND ((of_message_id IS NOT NULL AND of_message_id = ?)
         OR (status IN ('queued','sent','unknown') AND text = ? AND updated_at > ?))`,
    [accountId, fanId, msgId, text, Date.now() - 10 * 60 * 1000],
  );
  return !!row;
}

export async function recentAssistantReplies(accountId: string, fanId: string, since: number): Promise<number> {
  const row = await db.one<{ n: number }>(
    "SELECT COUNT(*) AS n FROM outbox WHERE account_id = ? AND fan_id = ? AND source = 'assistant' AND created_at > ? AND status != 'rejected'",
    [accountId, fanId, since],
  );
  return row!.n;
}

/** Claims up to 4 due reply jobs in one statement (SKIP LOCKED: two workers never take the same one). */
export const dueReplyJobs = () =>
  db.all<{ account_id: string; fan_id: string }>(
    `WITH due AS (SELECT account_id, fan_id FROM reply_jobs WHERE run_at <= ? ORDER BY run_at LIMIT 4 FOR UPDATE SKIP LOCKED)
     DELETE FROM reply_jobs j USING due WHERE j.account_id = due.account_id AND j.fan_id = due.fan_id
     RETURNING j.account_id, j.fan_id`,
    [Date.now()],
  );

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

/** Replies Jazz sent on its own (nobody approved them) since this time: the daily limit counts these. */
export async function autoSentSince(accountId: string, since: number): Promise<number> {
  const row = await db.one<{ n: number }>("SELECT COUNT(*) AS n FROM outbox WHERE account_id = ? AND source = 'assistant' AND approved_by IS NULL AND status = 'sent' AND updated_at > ?", [accountId, since]);
  return row!.n;
}

/** Sends of this account that went wrong since this time (failed, unknown, or waiting for a retry): the circuit breaker counts these. */
export async function recentSendTrouble(accountId: string, since: number): Promise<number> {
  const row = await db.one<{ n: number }>("SELECT COUNT(*) AS n FROM outbox WHERE account_id = ? AND updated_at > ? AND (status IN ('failed', 'unknown') OR (status = 'queued' AND attempts > 0))", [accountId, since]);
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
 * the fan is with a person, a draft waits for approval, or the account's AI is off.
 */
export const waitingChats = (now: number, minWaitMs: number, maxAgeMs: number) =>
  db.all<WaitingChat>(
    `SELECT f.account_id, f.fan_id, a.user_id AS owner_id, f.last_message_at AS since, f.assigned_user_id, COALESCE(NULLIF(f.nickname, ''), NULLIF(f.name, ''), f.username, f.fan_id) AS who
     FROM fans f JOIN accounts a ON a.account_id = f.account_id
     WHERE f.last_message_at IS NOT NULL AND f.last_message_at <= ? AND f.last_message_at > ?
       AND COALESCE((SELECT m.direction FROM messages m WHERE m.account_id = f.account_id AND m.fan_id = f.fan_id ORDER BY m.created_at DESC, m.id DESC LIMIT 1), 'out') = 'in'
       AND (f.mode = 'human' OR a.ai_enabled = 0 OR EXISTS (SELECT 1 FROM outbox o WHERE o.account_id = f.account_id AND o.fan_id = f.fan_id AND o.status = 'draft'))
     ORDER BY f.last_message_at LIMIT 500`,
    [now - minWaitMs, now - maxAgeMs],
  );

// ---- the "Gone quiet" bump
/** Accounts where Jazz is on: the bump runner looks at these. */
export const aiAccountIds = () => db.all<{ account_id: string }>("SELECT account_id FROM accounts WHERE ai_enabled = 1").then((r) => r.map((x) => x.account_id));

/** Bump drafts nobody has dealt with yet: the runner stops adding when too many wait. */
export async function pendingBumpDrafts(accountId: string): Promise<number> {
  const row = await db.one<{ n: number }>("SELECT COUNT(*) AS n FROM outbox WHERE account_id = ? AND campaign = 'bump' AND status = 'draft'", [accountId]);
  return Number(row?.n ?? 0);
}

/**
 * Fans whose chat has been still for at least `quietMs` (but not for `maxQuietMs`), who are with Jazz, have no draft waiting, and got no bump within `cooldownMs`.
 * The most recently active first: they are the likeliest to answer.
 */
export const quietFanIds = (accountId: string, now: number, quietMs: number, maxQuietMs: number, cooldownMs: number, limit: number) =>
  db.all<{ fan_id: string }>(
    `SELECT f.fan_id FROM fans f
     WHERE f.account_id = ? AND f.last_message_at IS NOT NULL AND f.last_message_at <= ? AND f.last_message_at > ? AND f.mode = 'assistant'
       AND COALESCE((SELECT m.direction FROM messages m WHERE m.account_id = f.account_id AND m.fan_id = f.fan_id ORDER BY m.created_at DESC, m.id DESC LIMIT 1), 'out') = 'out' -- the fan is not waiting for an answer
       AND NOT EXISTS (SELECT 1 FROM outbox o WHERE o.account_id = f.account_id AND o.fan_id = f.fan_id AND (o.status = 'draft' OR (o.campaign = 'bump' AND o.created_at > ? AND NOT (o.status = 'rejected' AND COALESCE(o.error, '') = 'fan handed to human'))))
     ORDER BY f.last_message_at DESC LIMIT ?`,
    [accountId, now - quietMs, now - maxQuietMs, now - cooldownMs, limit],
  ).then((r) => r.map((x) => x.fan_id));

/** Shadow mode: how Jazz's drafts fared. Of the drafts written since `since` (account in draft mode), how many the auto-send checks would have let go, and what the team did with those. */
export async function shadowCounts(accountId: string, since: number) {
  const r = await db.one<{ drafts: number; would: number; same: number; edited: number; rejected: number; open: number }>(
    `SELECT COUNT(*) AS drafts,
       COUNT(*) FILTER (WHERE would_auto = 1) AS would,
       COUNT(*) FILTER (WHERE would_auto = 1 AND approved_by IS NOT NULL AND draft_text = text) AS same,
       COUNT(*) FILTER (WHERE would_auto = 1 AND approved_by IS NOT NULL AND draft_text <> text) AS edited,
       COUNT(*) FILTER (WHERE would_auto = 1 AND status = 'rejected') AS rejected,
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
/** Chats of accounts with Jazz on and an AI key, whose fan wrote after `activeSince` and since the AI last read them, and not in the last `everyMs`. */
export const fansForAiFacts = (activeSince: number, everyMs: number, limit: number) =>
  db.all<{ account_id: string; fan_id: string }>(
    `SELECT f.account_id, f.fan_id FROM fans f JOIN accounts a ON a.account_id = f.account_id
     WHERE a.ai_enabled = 1 AND EXISTS (SELECT 1 FROM ai_keys k WHERE k.user_id = a.user_id) AND f.has_chat AND f.last_message_at > ? AND f.last_message_at > COALESCE(f.ai_facts_at, 0) AND COALESCE(f.ai_facts_at, 0) < ?
     ORDER BY f.last_message_at DESC LIMIT ?`,
    [activeSince, Date.now() - everyMs, limit],
  );
export const markAiFacts = (accountId: string, fanId: string) => db.run("UPDATE fans SET ai_facts_at = ? WHERE account_id = ? AND fan_id = ?", [Date.now(), accountId, fanId]);
