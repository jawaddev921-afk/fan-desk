import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeAppPool, startTestDb } from "../../support/pgserver.ts";

const pg = await startTestDb();
process.env.DATABASE_URL = pg.url;
process.env.DB_POOL_MAX = "1";
process.env.APP_SECRET ||= "ab".repeat(32);
const { db } = await import("../../../src/lib/db.ts");
const users = await import("../../../src/features/auth/queries.ts");
const q = await import("../../../src/features/inbox/queries.ts");
const aq = await import("../../../src/features/accounts/queries.ts");
const { encrypt } = await import("../../../src/lib/crypto.ts");

after(async () => {
  await closeAppPool();
  await pg.stop();
});

const A = "acct_hist";
const [o, c1, c2] = [(await users.insertUser("o@hist.test", "x", "Olga")).id, (await users.insertUser("c1@hist.test", "x", "Ann")).id, (await users.insertUser("c2@hist.test", "x", "Bea")).id];
await db.run("INSERT INTO fans (account_id, fan_id, username, last_message_at) VALUES (?, '9001', 'sam', ?)", [A, Date.now()]);

test("each change of holder is logged once with who, from and to; setting the same holder again logs nothing", async () => {
  await q.setAssigned(A, "9001", c1, o);
  await q.setAssigned(A, "9001", c1, o);
  await q.setAssigned(A, "9001", c2, o);
  await q.setAssigned(A, "9001", null, o);
  const h = (await q.assignmentHistory(A, "9001")).map((e) => [e.from_name, e.to_name, e.by_name]);
  assert.deepEqual(h, [["Bea", null, "Olga"], ["Ann", "Bea", "Olga"], [null, "Ann", "Olga"]]);
});

test("moving a leaving member's chats is logged too", async () => {
  await aq.insertConnection(o, { keyEnc: encrypt("ofmapi_test_key_000000000000"), last4: "0000", teamName: null, teamSlug: null, credits: null, webhookToken: "h".repeat(24), webhookSecretEnc: encrypt("s") });
  await aq.insertAccount(A, o, "hist", "Hist", "{}");
  await q.setAssigned(A, "9001", c1, o);
  assert.equal(await aq.moveChats(o, c1, c2, o), 1);
  const [last] = await q.assignmentHistory(A, "9001");
  assert.deepEqual([last!.from_name, last!.to_name, last!.by_name], ["Ann", "Bea", "Olga"]);
});
