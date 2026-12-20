import assert from "node:assert/strict";
import { after, test } from "node:test";
import { startFakeOfmapi } from "../../support/fakeofmapi.ts";
import { closeAppPool, startTestDb } from "../../support/pgserver.ts";

const pg = await startTestDb();
const fake = await startFakeOfmapi([1, 3]);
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

const user = await users.insertUser("catchup@example.com", "x");
await accounts.insertConnection(user.id, { keyEnc: encrypt("ofmapi_test_key_000000000000"), last4: "0000", teamName: null, teamSlug: null, credits: null, webhookToken: "t".repeat(24), webhookSecretEnc: encrypt("s") });
const ACCT = "acct_catchup";
await accounts.insertAccount(ACCT, user.id, "catch", "Catch", "{}");

test("a chat that was read to its first message needs only its newest pages when a message arrives, not its whole past again", async () => {
  fake.stats.messagePageSize = 1; // every chat has two messages: two pages each
  await inbox.runSyncSteps();
  assert.equal((await accounts.getAccount(ACCT))!.sync_status, "done");
  assert.equal(fake.stats.conversation, 4); // 2 chats x 2 pages
  assert.equal((await db.one<{ n: number }>("SELECT COUNT(*) AS n FROM fans WHERE account_id = ? AND history_done", [ACCT]))!.n, 2);

  fake.addLatest(1000, "a new message"); // the chat now has three messages: the new one, then the two stored ones
  await accounts.startAccountSync(ACCT);
  const before = fake.stats.conversation;
  await inbox.runSyncSteps();
  assert.equal(fake.stats.conversation - before, 2); // the new message's page, then one page with nothing new: caught up (without the stop it would read all three)
  assert.equal((await db.one<{ n: number }>("SELECT COUNT(*) AS n FROM messages WHERE account_id = ? AND fan_id = '1000'", [ACCT]))!.n, 3);
  assert.equal((await db.one<{ n: number }>("SELECT COUNT(*) AS n FROM fans WHERE account_id = ? AND history_done", [ACCT]))!.n, 2); // still complete
});

test("an import that finished starts again by itself for a chat not read to its first message, once the idle time has passed", async () => {
  await db.run("UPDATE fans SET history_done = false, history_cursor = NULL WHERE account_id = ? AND fan_id = '1000'", [ACCT]);
  await db.run("UPDATE accounts SET sync_updated_at = ? WHERE account_id = ?", [Date.now(), ACCT]);
  await inbox.runSyncSteps(); // too soon: the import ended a moment ago
  assert.equal((await db.one<{ n: number }>("SELECT COUNT(*) AS n FROM fans WHERE account_id = ? AND fan_id = '1000' AND history_done", [ACCT]))!.n, 0);
  await db.run("UPDATE accounts SET sync_updated_at = ? WHERE account_id = ?", [Date.now() - 31 * 60_000, ACCT]);
  await inbox.runSyncSteps(); // after the idle time it starts and reads the chat to its first message
  assert.equal((await db.one<{ n: number }>("SELECT COUNT(*) AS n FROM fans WHERE account_id = ? AND fan_id = '1000' AND history_done", [ACCT]))!.n, 1);
  assert.equal((await accounts.getAccount(ACCT))!.sync_status, "done");
});
