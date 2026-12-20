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
const accounts = await import("../../../src/features/accounts/queries.ts");
const inboxQ = await import("../../../src/features/inbox/queries.ts");
const inbox = await import("../../../src/features/inbox/service.ts");
const creator = await import("../../../src/features/creator/service.ts");

after(async () => {
  await fake.stop();
  await closeAppPool();
  await pg.stop();
});

const user = await users.insertUser("roster@example.com", "x");
await accounts.insertConnection(user.id, { keyEnc: encrypt("ofmapi_test_key_000000000000"), last4: "0000", teamName: null, teamSlug: null, credits: null, webhookToken: "t".repeat(24), webhookSecretEnc: encrypt("s") });
const ACCT = "acct_roster";
await accounts.insertAccount(ACCT, user.id, "roster", "Roster", "{}");
const roster = async () => (await accounts.getAccount(ACCT))!;
const all = { match: "all" as const, rules: [] };

test("the whole roster is read a request at a time, and a fan who already has a chat keeps spend and chat", async () => {
  // fan 7001 wrote before: his chat and his spend are ours
  await inboxQ.upsertFan(ACCT, "7001", { username: "chatty", name: "Chatty" });
  await inboxQ.addMessage(ACCT, "7001", "in", "fan", "hi", { ofId: "m1", createdAt: 5000 });
  await inboxQ.setFanStats(ACCT, "7001", 40, null);

  await db.run("UPDATE accounts SET sync_status = 'done' WHERE account_id = ?", [ACCT]);
  await accounts.startRoster(ACCT);
  for (let i = 0; i < 10 && (await roster()).roster_status === "running"; i++) await inbox.runRosterSteps({ paceMs: 0 });
  const done = await roster();
  assert.equal(done.roster_status, "done");
  assert.equal(done.roster_count, 120);
  assert.equal(fake.stats.rosterCalls, 3); // 5 pages of 10 per request: 50, 50 and 20 fans
  assert.equal((await db.one<{ n: number }>("SELECT COUNT(*) AS n FROM fans WHERE account_id = ?", [ACCT]))!.n, 120);

  const chatty = (await inboxQ.getFan(ACCT, "7001"))!;
  assert.equal(chatty.total_spend, 40);
  assert.equal(chatty.last_message_at, 5000);
  const lurker = (await inboxQ.getFan(ACCT, "7002"))!;
  assert.equal(lurker.name, "Roster & 2"); // the provider's name is plain text
  assert.equal(lurker.last_message_at, null);
  assert.equal(lurker.has_chat, false);
  assert.ok(lurker.subscribed_at && lurker.expires_at);
});

test("a fan who only ever received our messages is still a chat fan (last_message_at only moves on the fan's own messages)", async () => {
  await inboxQ.upsertFan(ACCT, "7010", { username: "silent" });
  await inboxQ.addMessage(ACCT, "7010", "out", "human", "hello?", { ofId: "o1", createdAt: 6000 });
  assert.equal((await inboxQ.getFan(ACCT, "7010"))!.last_message_at, null);
  assert.ok((await inboxQ.listFans(ACCT)).some((f) => f.fan_id === "7010"));
});

test("the inbox lists only the fans who have a chat, the audience counts the whole roster, and a subscription that has ended is its own rule", async () => {
  assert.deepEqual((await inboxQ.listFans(ACCT)).map((f) => f.fan_id).sort(), ["7001", "7010"]);
  assert.equal((await creator.previewFans(ACCT, all, "", { page: 1, size: 5, desc: true })).total, 120);
  const expired = { match: "all" as const, rules: [{ field: "expired", op: "=", value: "yes" }] };
  const active = { match: "all" as const, rules: [{ field: "expired", op: "=", value: "no" }] };
  assert.equal((await creator.previewFans(ACCT, expired, "", { page: 1, size: 5, desc: true })).total, 40); // every third
  assert.equal((await creator.previewFans(ACCT, active, "", { page: 1, size: 5, desc: true })).total, 80);
});

test("spend is read for the whole roster, 20 fans a call", async () => {
  fake.setSpend(7003, 25);
  await db.run("UPDATE accounts SET sync_status = 'done' WHERE account_id = ?", [ACCT]); // the chats are imported: the whole roster is read (while they are not, only the fans with a chat)
  await creator.runSpendFill();
  assert.ok(fake.stats.spendMaxIds <= 20 && fake.stats.spendMaxIds > 1, `most ids in a call: ${fake.stats.spendMaxIds}`);
  assert.equal((await db.one<{ n: number }>("SELECT COUNT(*) AS n FROM fans WHERE account_id = ? AND stats_at IS NULL", [ACCT]))!.n, 0);
  assert.equal((await inboxQ.getFan(ACCT, "7003"))!.total_spend, 25);
});

test("a roster starts by itself once the chats are imported, and again a day after it finished", async () => {
  const B = "acct_roster2";
  await accounts.insertAccount(B, user.id, "roster2", "Roster 2", "{}");
  await accounts.startDueRosters();
  assert.equal((await accounts.getAccount(B))!.roster_status, "idle"); // the chats are not imported yet
  await db.run("UPDATE accounts SET sync_status = 'done' WHERE account_id = ?", [B]);
  await accounts.startDueRosters();
  assert.equal((await accounts.getAccount(B))!.roster_status, "running");
  await db.run("UPDATE accounts SET roster_status = 'done', roster_updated_at = ? WHERE account_id = ?", [Date.now() - 25 * 3_600_000, B]);
  await accounts.startDueRosters();
  assert.equal((await accounts.getAccount(B))!.roster_status, "running");
  await db.run("UPDATE accounts SET roster_status = 'done', roster_updated_at = ? WHERE account_id = ?", [Date.now() - 3_600_000, B]);
  await accounts.startDueRosters();
  assert.equal((await accounts.getAccount(B))!.roster_status, "done"); // read an hour ago: left alone
});

test("chats first: the roster waits while the chat import is still running", async () => {
  await db.run("UPDATE accounts SET sync_status = 'running' WHERE account_id = ?", [ACCT]);
  await accounts.startRoster(ACCT);
  const before = fake.stats.rosterCalls;
  await inbox.runRosterSteps({ paceMs: 0 });
  assert.equal(fake.stats.rosterCalls, before); // no roster request
  await db.run("UPDATE accounts SET sync_status = 'done' WHERE account_id = ?", [ACCT]);
  await inbox.runRosterSteps({ paceMs: 0 });
  assert.equal(fake.stats.rosterCalls, before + 1); // chats done: the roster goes on
});
