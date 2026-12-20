import assert from "node:assert/strict";
import { after, test } from "node:test";
import { startFakeOfmapi } from "../../support/fakeofmapi.ts";
import { closeAppPool, startTestDb } from "../../support/pgserver.ts";

const pg = await startTestDb();
const fake = await startFakeOfmapi([1]);
process.env.DATABASE_URL = pg.url;
process.env.DB_POOL_MAX = "1";
process.env.APP_SECRET ||= "ab".repeat(32);
process.env.OFMAPI_BASE_URL = fake.base;
const { db } = await import("../../../src/lib/db.ts");
const { encrypt } = await import("../../../src/lib/crypto.ts");
const users = await import("../../../src/features/auth/queries.ts");
const q = await import("../../../src/features/accounts/queries.ts");
const { IMPORT_DAILY_CALLS, IMPORT_PAUSES_MS } = await import("../../../src/features/accounts/schema.ts");
const inboxQ = await import("../../../src/features/inbox/queries.ts");
const creator = await import("../../../src/features/creator/service.ts");

after(async () => {
  await fake.stop();
  await closeAppPool();
  await pg.stop();
});

const user = await users.insertUser("guard@example.com", "x");
await q.insertConnection(user.id, { keyEnc: encrypt("ofmapi_test_key_000000000000"), last4: "0000", teamName: null, teamSlug: null, credits: null, webhookToken: "t".repeat(24), webhookSecretEnc: encrypt("s") });
const A = "acct_guard";
await q.insertAccount(A, user.id, "guard", "Guard", "{}");
const HOUR = 3_600_000;

test("a warning from OnlyFans pauses the import for longer each time, and the fourth time until the owner resumes it", async () => {
  const t0 = 1_000_000_000_000;
  assert.equal(await q.importBlock(A, t0), null);
  assert.equal(await q.tripImport(A, "too many requests", t0), t0 + IMPORT_PAUSES_MS[0]); // 10 minutes
  assert.match((await q.importBlock(A, t0 + 60_000))!.reason, /strike 1 of 3/);
  assert.equal(await q.importBlock(A, t0 + IMPORT_PAUSES_MS[0] + 1), null); // over by itself
  assert.equal(await q.tripImport(A, "too many requests", t0 + HOUR / 2), t0 + HOUR / 2 + IMPORT_PAUSES_MS[1]); // an hour
  assert.equal(await q.tripImport(A, "too many requests", t0 + 2 * HOUR), t0 + 2 * HOUR + IMPORT_PAUSES_MS[2]); // six hours
  const forGood = await q.tripImport(A, "too many requests", t0 + 10 * HOUR);
  assert.ok(forGood > t0 + 365 * 24 * HOUR); // the fourth: only the owner can start it again
  assert.match((await q.importBlock(A, t0 + 11 * HOUR))!.reason, /until you resume/);
  await q.resumeImport(A);
  assert.equal(await q.importBlock(A, t0 + 11 * HOUR), null);
  assert.equal(await q.tripImport(A, "again", t0 + 12 * HOUR), t0 + 12 * HOUR + IMPORT_PAUSES_MS[0]); // the strikes were forgotten
});

test("strikes older than a day are forgotten", async () => {
  await q.resumeImport(A);
  const t0 = 2_000_000_000_000;
  await q.tripImport(A, "x", t0);
  await q.tripImport(A, "x", t0 + HOUR);
  assert.equal(await q.tripImport(A, "x", t0 + 30 * HOUR), t0 + 30 * HOUR + IMPORT_PAUSES_MS[0]); // a day and more later: the first strike again
});

test("the day's calls are counted, the import stops when they are used up, and starts again the next day", async () => {
  await q.resumeImport(A);
  const day = Date.parse("2026-12-04T10:00:00Z");
  await q.countImportCalls(A, 5, day);
  await q.countImportCalls(A, IMPORT_DAILY_CALLS - 5, day);
  const block = (await q.importBlock(A, day))!;
  assert.match(block.reason, /budget/);
  assert.equal(block.until, Date.parse("2026-12-05T00:00:00Z"));
  assert.equal(await q.importBlock(A, Date.parse("2026-12-05T00:00:01Z")), null); // a new day
  await q.countImportCalls(A, 3, Date.parse("2026-12-05T01:00:00Z"));
  assert.equal((await q.getAccount(A))!.import_calls, 3); // the count started again
});

test("a paused account, or one out of calls today, is not picked by the workers", async () => {
  await q.resumeImport(A);
  await db.run("UPDATE accounts SET sync_status = 'running', sync_lease_until = NULL, roster_status = 'running', roster_lease_until = NULL, import_day = NULL, import_calls = 0 WHERE account_id = ?", [A]);
  await q.pauseImport(A);
  assert.equal((await q.claimRunningSyncs(1000)).length, 0);
  await db.run("UPDATE accounts SET sync_status = 'done' WHERE account_id = ?", [A]); // chats first: the roster is only claimed once the chats are done
  assert.equal((await q.claimRosters(1000)).length, 0);
  await q.resumeImport(A);
  await db.run("UPDATE accounts SET sync_status = 'running', sync_lease_until = NULL WHERE account_id = ?", [A]);
  await q.countImportCalls(A, IMPORT_DAILY_CALLS);
  assert.equal((await q.claimRunningSyncs(1000)).length, 0);
  await db.run("UPDATE accounts SET sync_status = 'done' WHERE account_id = ?", [A]); // chats first: the roster is only claimed once the chats are done
  assert.equal((await q.claimRosters(1000)).length, 0);
  await db.run("UPDATE accounts SET import_calls = 0 WHERE account_id = ?", [A]);
  await db.run("UPDATE accounts SET sync_status = 'running', sync_lease_until = NULL WHERE account_id = ?", [A]);
  assert.equal((await q.claimRunningSyncs(1000)).length, 1);
  await db.run("UPDATE accounts SET sync_status = 'done' WHERE account_id = ?", [A]); // chats first: the roster is only claimed once the chats are done
  assert.equal((await q.claimRosters(1000)).length, 1);
  await db.run("UPDATE accounts SET sync_status = 'done', roster_status = 'done' WHERE account_id = ?", [A]);
});

test("while the chats or the roster are imported, spend is read only for the fans with a chat, one call a round; afterwards for the whole roster", async () => {
  const B = "acct_guard_spend";
  await q.insertAccount(B, user.id, "gs", "GS", "{}");
  await inboxQ.upsertFan(B, "1", {}); // a fan with a chat
  await inboxQ.upsertRoster(B, Array.from({ length: 60 }, (_, i) => ({ id: String(100 + i), username: null, name: null, avatar: null, subscribedAt: null, expiresAt: null })));
  await db.run("UPDATE accounts SET sync_status = 'done', roster_status = 'running' WHERE account_id = ?", [B]); // a new account starts with its chats being imported
  fake.stats.spendCalls = 0;
  await creator.runSpendFill();
  assert.equal(fake.stats.spendCalls, 1);
  assert.notEqual((await inboxQ.getFan(B, "1"))!.stats_at, null);
  assert.equal((await db.one<{ n: number }>("SELECT COUNT(*) AS n FROM fans WHERE account_id = ? AND stats_at IS NULL", [B]))!.n, 60); // the roster waits
  await db.run("UPDATE accounts SET roster_status = 'done' WHERE account_id = ?", [B]);
  await creator.runSpendFill();
  assert.equal((await db.one<{ n: number }>("SELECT COUNT(*) AS n FROM fans WHERE account_id = ? AND stats_at IS NULL", [B]))!.n, 0);
});
