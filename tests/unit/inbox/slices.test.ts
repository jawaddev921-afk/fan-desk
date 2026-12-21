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

const user = await users.insertUser("slices@example.com", "x");
await accounts.insertConnection(user.id, { keyEnc: encrypt("ofmapi_test_key_000000000000"), last4: "0000", teamName: null, teamSlug: null, credits: null, webhookToken: "t".repeat(24), webhookSecretEnc: encrypt("s") });
const ACCT = "acct_slices";
await accounts.insertAccount(ACCT, user.id, "slices", "Slices", "{}");

test("a chat longer than one visit is read in slices (the short chat finishes first) and ends read to its first message, nothing skipped", async () => {
  fake.stats.messagePageSize = 1; // a page is one message: the long chat is 152 pages, more than one visit (100 pages)
  for (let i = 0; i < 150; i++) fake.addLatest(1000, `m${i}`);
  await inbox.runSyncSteps();
  const a = (await accounts.getAccount(ACCT))!;
  assert.equal(a.sync_status, "done");
  assert.equal((await db.one<{ n: number }>("SELECT COUNT(*) AS n FROM fans WHERE account_id = ? AND has_chat AND history_done", [ACCT]))!.n, 2);
  assert.equal((await db.one<{ n: number }>("SELECT COUNT(*) AS n FROM messages WHERE account_id = ? AND fan_id = '1000'", [ACCT]))!.n, 152); // all of it
  assert.equal(fake.stats.inbox, 1); // the second part reads from our own list: the inbox is not walked again
});
