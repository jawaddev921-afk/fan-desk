import assert from "node:assert/strict";
import { after, test } from "node:test";
import { startFakeOfmapi } from "../../support/fakeofmapi.ts";
import { closeAppPool, startTestDb } from "../../support/pgserver.ts";

// The import order: active chats (a message in the last 30 days) first and only their newest pages, quiet chats only listed;
// then the history rounds, beside which the payment ledger may run.
const pg = await startTestDb();
const fake = await startFakeOfmapi([1, 2, 45, 90], 10); // chats 1000..1003, all on one inbox page
process.env.DATABASE_URL = pg.url;
process.env.DB_POOL_MAX = "1";
process.env.APP_SECRET ||= "ab".repeat(32);
process.env.OFMAPI_BASE_URL = fake.base;
const { db } = await import("../../../src/lib/db.ts");
const { encrypt } = await import("../../../src/lib/crypto.ts");
const users = await import("../../../src/features/auth/queries.ts");
const accounts = await import("../../../src/features/accounts/queries.ts");
const inbox = await import("../../../src/features/inbox/service.ts");

after(async () => {
  await fake.stop();
  await closeAppPool();
  await pg.stop();
});

const user = await users.insertUser("rounds@example.com", "x");
await accounts.insertConnection(user.id, { keyEnc: encrypt("ofmapi_test_key_000000000000"), last4: "0000", teamName: null, teamSlug: null, credits: null, webhookToken: "r".repeat(24), webhookSecretEnc: encrypt("s") });
const ACCT = "acct_rounds1";
await accounts.insertAccount(ACCT, user.id, "lexi", "Lexi", "{}");

test("active chats come first with only their newest 40 pages; quiet chats and the rest of a long chat come in the history rounds", async () => {
  for (let i = 0; i < 60; i++) fake.addLatest(1000, `msg ${i}`); // chat 1000: 62 messages
  fake.stats.messagePageSize = 1; // one message a page: chat 1000 is 62 pages
  await inbox.runSyncSteps();

  const runs = fake.stats.conversationLog.filter((id, i, all) => id !== all[i - 1]); // the order, each run of reads of one chat once
  assert.deepEqual(runs, [1000, 1001, 1002, 1003, 1000]); // 45 and 90 days quiet: not read in the walk; then the unread ones fewest first, the long chat last
  assert.equal(fake.stats.conversationLog.slice(0, 40).every((id) => id === 1000), true);
  assert.equal(fake.stats.conversationLog[40], 1001); // the first visit stopped after 40 pages

  const a = (await accounts.getAccount(ACCT))!;
  assert.deepEqual([a.sync_status, a.sync_chats], ["done", 4]);
  const n = await db.one<{ n: number }>("SELECT COUNT(*)::int AS n FROM messages WHERE account_id = ?", [ACCT]);
  assert.equal(n!.n, 62 + 2 + 2 + 2); // nothing was skipped in the end
});

test("the payment ledger waits during the walk of the active chats and starts beside the history rounds", async () => {
  await db.run("UPDATE accounts SET sync_status = 'running', sync_cursor = NULL, pay_status = 'idle' WHERE account_id = ?", [ACCT]);
  await accounts.startDuePayments();
  assert.equal((await accounts.getAccount(ACCT))!.pay_status, "idle"); // still walking the active chats: money waits
  assert.equal((await accounts.claimPayments(60_000)).length, 0);

  await db.run("UPDATE accounts SET sync_cursor = 'history' WHERE account_id = ?", [ACCT]);
  await accounts.startDuePayments();
  assert.equal((await accounts.getAccount(ACCT))!.pay_status, "running");
  assert.deepEqual((await accounts.claimPayments(60_000)).map((x) => x.account_id), [ACCT]);
});
