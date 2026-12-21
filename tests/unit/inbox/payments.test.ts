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

after(async () => {
  await fake.stop();
  await closeAppPool();
  await pg.stop();
});

const user = await users.insertUser("pay@example.com", "x");
await accounts.insertConnection(user.id, { keyEnc: encrypt("ofmapi_test_key_000000000000"), last4: "0000", teamName: null, teamSlug: null, credits: null, webhookToken: "t".repeat(24), webhookSecretEnc: encrypt("s") });
const ACCT = "acct_pay";
await accounts.insertAccount(ACCT, user.id, "pay", "Pay", "{}");
const acct = async () => (await accounts.getAccount(ACCT))!;
const run = async () => { await inbox.runPaymentSteps({ paceMs: 0 }); for (let i = 0; i < 12 && (await acct()).pay_status === "running"; i++) await inbox.runPaymentSteps({ paceMs: 0 }); };
const day = 86_400_000;
const T0 = Date.now() - 100 * day;
// 25 payments of 3 fans: fan 11 tips twice and buys a PPV, a payment without a fan (a payout-like row) is skipped by the reader
fake.stats.ledger.push(...Array.from({ length: 25 }, (_, i) => ({ id: `t${i}`, type: i % 5 === 0 ? "tip" : "message", amount: 5 + i, userId: 10 + (i % 3), at: T0 + i * day })));

test("the ledger waits for the chats, then every payment of every fan is stored, whether or not the fan has a chat", async () => {
  await db.run("UPDATE accounts SET sync_status = 'running' WHERE account_id = ?", [ACCT]);
  await db.run("UPDATE accounts SET pay_status = 'running' WHERE account_id = ?", [ACCT]);
  await inbox.runPaymentSteps({ paceMs: 0 });
  assert.equal(fake.stats.ledgerCalls, 0); // chats first
  await db.run("UPDATE accounts SET sync_status = 'done' WHERE account_id = ?", [ACCT]);
  await run();
  const a = await acct();
  assert.equal(a.pay_status, "done");
  assert.ok(a.pay_full_at);
  assert.equal((await db.one<{ n: number }>("SELECT COUNT(*) AS n FROM fan_payments WHERE account_id = ?", [ACCT]))!.n, 25);
  assert.equal(fake.stats.ledgerCalls, 1); // 5 pages of 10 in one request: all 25
  assert.equal((await inboxQ.paymentsOfFan(ACCT, "10")).length, 9); // fans 10, 11, 12 got 9, 8, 8 payments
});

test("tips are summed per fan, and only once the whole ledger was read", async () => {
  const tips = await inboxQ.tipsOf(ACCT, ["10", "11", "12"]);
  assert.equal(tips.get("10"), 5 + 20); // i = 0 and i = 15 are both fan 10's (i % 3 == 0): amounts 5 and 20
  assert.equal((await inboxQ.paymentsOfFan(ACCT, "10")).filter((p) => p.type === "tip").length, 2);
  assert.equal(await inboxQ.ledgerRead(ACCT), true);
});

test("a later walk stops at the first page it already knows, takes the new payments, and a pending payment turning done is a change", async () => {
  fake.stats.ledger.push({ id: "t100", type: "tip", amount: 50, userId: 11, at: Date.now(), status: "loading" });
  await db.run("UPDATE accounts SET pay_status = 'done', pay_updated_at = 0 WHERE account_id = ?", [ACCT]); // an hour has passed
  const before = fake.stats.ledgerCalls;
  await run();
  assert.equal(fake.stats.ledgerCalls - before, 1); // the first (newest) request had the new payment, and the walk ended there (hasMore is false: 26 payments in 5 pages)
  assert.equal((await inboxQ.paymentsOfFan(ACCT, "11"))[0]!.status, "loading");
  fake.stats.ledger.find((t) => t.id === "t100")!.status = "done";
  await db.run("UPDATE accounts SET pay_status = 'done', pay_updated_at = 0 WHERE account_id = ?", [ACCT]);
  await run();
  assert.equal((await inboxQ.paymentsOfFan(ACCT, "11"))[0]!.status, "done"); // the pending payment is updated
  assert.equal((await db.one<{ n: number }>("SELECT COUNT(*) AS n FROM fan_payments WHERE account_id = ?", [ACCT]))!.n, 26);
});

test("a long ledger is read in requests of 50, and a refresh reads only until a page it already has", async () => {
  fake.stats.ledger.push(...Array.from({ length: 100 }, (_, i) => ({ id: `o${i}`, type: "message", amount: 3, userId: 13, at: T0 - (i + 1) * day })));
  await db.run("DELETE FROM fan_payments WHERE account_id = ?", [ACCT]);
  await db.run("UPDATE accounts SET pay_status = 'running', pay_cursor = NULL, pay_full_at = NULL WHERE account_id = ?", [ACCT]); // never read
  let before = fake.stats.ledgerCalls;
  await run();
  assert.equal(fake.stats.ledgerCalls - before, 3); // 126 payments: 50, 50, 26
  assert.equal((await db.one<{ n: number }>("SELECT COUNT(*) AS n FROM fan_payments WHERE account_id = ?", [ACCT]))!.n, 126);
  fake.stats.ledger.push({ id: "t200", type: "tip", amount: 9, userId: 12, at: Date.now() + 1000 });
  await db.run("UPDATE accounts SET pay_status = 'done', pay_updated_at = 0 WHERE account_id = ?", [ACCT]);
  before = fake.stats.ledgerCalls;
  await run();
  assert.equal(fake.stats.ledgerCalls - before, 2); // the newest request has the new payment, the next is all known: stop (the third request is never made)
  assert.equal((await db.one<{ n: number }>("SELECT COUNT(*) AS n FROM fan_payments WHERE account_id = ?", [ACCT]))!.n, 127);
});

test("an account that is not a creator has no ledger: it fails at once and is not asked again every minute", async () => {
  fake.stats.ledgerNotCreator = true;
  fake.stats.ledgerCalls = 0;
  await db.run("UPDATE accounts SET pay_status = 'running', pay_cursor = NULL, pay_count = 0, pay_lease_until = NULL, pay_updated_at = ? WHERE account_id = ?", [Date.now(), ACCT]);
  await inbox.runPaymentSteps({ paceMs: 0 });
  assert.equal(fake.stats.ledgerCalls, 1);
  const a = await acct();
  assert.equal(a.pay_status, "failed");
  assert.match(a.pay_error ?? "", /not a creator/);
  await inbox.runPaymentSteps({ paceMs: 0 });
  assert.equal(fake.stats.ledgerCalls, 1); // nothing more until the six-hour retry
  fake.stats.ledgerNotCreator = false;
});
