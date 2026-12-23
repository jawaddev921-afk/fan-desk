import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeAppPool, startTestDb } from "../../support/pgserver.ts";

const pg = await startTestDb();
process.env.DATABASE_URL = pg.url;
process.env.DB_POOL_MAX = "1";
process.env.APP_SECRET ||= "ab".repeat(32);
const { db } = await import("../../../src/lib/db.ts");
const { encrypt } = await import("../../../src/lib/crypto.ts");
const users = await import("../../../src/features/auth/queries.ts");
const accounts = await import("../../../src/features/accounts/queries.ts");
const creator = await import("../../../src/features/creator/service.ts");
const { defaultSettings } = await import("../../../src/features/accounts/schema.ts");
const { runQuietBumps } = await import("../../../src/features/assistant/service.ts");

after(async () => {
  await closeAppPool();
  await pg.stop();
});

const user = await users.insertUser("bump@example.com", "x");
await accounts.insertConnection(user.id, { keyEnc: encrypt("ofmapi_test_key_000000000000"), last4: "0000", teamName: null, teamSlug: null, credits: null, webhookToken: "b".repeat(24), webhookSecretEnc: encrypt("s") });
const A = "acct_bump";
await accounts.insertAccount(A, user.id, "bump", "Bump", "{}");
await creator.updateFlags(user.id, A, { enabled: true, bump: true });
await creator.createItem(A, "bump", true, { message: "hey {name}, miss you 😘", price: 0, trigger: "Gone quiet", media: [], onlyLists: [], neverLists: [] });

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const T = 1_800_000_000_000; // a fixed "now": every age below is measured from it
let clock = T;
const run = () => runQuietBumps((clock += 6 * 60_000)); // each run is past the 5 minute pause between runs
const fan = async (id: string, ageH: number, opts: { last?: "in" | "out"; mode?: string; name?: string } = {}) => {
  const at = T - ageH * HOUR;
  await db.run("INSERT INTO fans (account_id, fan_id, username, name, mode, last_message_at, has_chat) VALUES (?, ?, ?, ?, ?, ?, true)", [A, id, `u${id}`, opts.name ?? `Fan ${id}`, opts.mode ?? "assistant", at]);
  await db.run("INSERT INTO messages (account_id, fan_id, direction, source, text, created_at) VALUES (?, ?, ?, 'fan', 'hi', ?)", [A, id, opts.last ?? "out", at]);
};
const say = (id: string, direction: "in" | "out", ageH: number, source = "human") => db.run("INSERT INTO messages (account_id, fan_id, direction, source, text, created_at) VALUES (?, ?, ?, ?, 'x', ?)", [A, id, direction, source, T - ageH * HOUR]);
const reset = async () => { for (const t of ["outbox", "fans", "messages"]) await db.run(`DELETE FROM ${t} WHERE account_id = ?`, [A]); };
const drafts = () => db.all<{ fan_id: string; text: string; status: string; campaign: string | null; decision: string | null }>("SELECT fan_id, text, status, campaign, decision FROM outbox WHERE account_id = ? ORDER BY fan_id", [A]);

test("a fan whose chat went quiet gets a bump draft with his name, never a sent message", async () => {
  await fan("q1", 30, { name: "Sam" });
  assert.equal(await run(), 1);
  assert.deepEqual(await drafts(), [{ fan_id: "q1", text: "hey Sam, miss you 😘", status: "draft", campaign: "bump", decision: "draft" }]);
});

test("the right fans only: not one who is waiting for an answer, not a recent chat, not one with a person, not a long-gone fan", async () => {
  await reset();
  await fan("w1", 30, { last: "in" }); // he wrote last: someone must answer, not a bump
  await fan("w2", 2); // spoke two hours ago
  await fan("w3", 30, { mode: "human" });
  await fan("w4", 60 * 24); // quiet for 60 days
  await fan("w5", 30);
  await say("w5", "out", 2); // we wrote two hours ago: he wrote 30 hours ago, but the chat is not quiet
  assert.equal(await run(), 0);
  assert.equal((await drafts()).length, 0);
});

test("the same fan is not bumped twice: a draft waiting blocks it, and so does a bump inside the cooldown", async () => {
  await reset();
  await creator.createItem(A, "bump", true, { message: "still thinking of you {name}", price: 0, trigger: "Gone quiet", media: [], onlyLists: [], neverLists: [] }); // a second text: one fan is never sent the same words twice
  await fan("q1", 30);
  assert.equal(await run(), 1);
  assert.equal(await run(), 0); // its draft is still waiting
  await db.run("UPDATE outbox SET status = 'sent', created_at = ? WHERE account_id = ?", [clock - 2 * DAY, A]); // sent two days ago: inside the 3 days
  assert.equal(await run(), 0);
  await db.run("UPDATE outbox SET created_at = ? WHERE account_id = ?", [clock - 4 * DAY, A]); // four days ago: outside
  assert.equal(await run(), 1);
});

test("a run adds at most 25 drafts, and nothing new while 100 wait", async () => {
  await reset();
  for (let i = 0; i < 130; i++) await fan(`m${i}`, 30 + i);
  assert.equal(await run(), 25);
  assert.equal(await run(), 25);
  assert.equal(await run(), 25);
  assert.equal(await run(), 25);
  assert.equal((await drafts()).length, 100);
  assert.equal(await run(), 0); // the cap: a person has to deal with these first
});

test("the switches are the trigger: 'Bump fans' works while 'Handle chats' is off, and nothing happens when it, or Jazz as a whole, is off, or no 'Gone quiet' bump is live", async () => {
  await reset();
  await fan("z1", 30); // an eligible fan: the zero below is because of the switches
  await creator.updateFlags(user.id, A, { bump: false });
  assert.equal(await run(), 0);
  await creator.updateFlags(user.id, A, { bump: true, enabled: false });
  assert.equal(await run(), 0);
  await creator.updateFlags(user.id, A, { enabled: true });
  await db.run("UPDATE creator_items SET live = 0 WHERE account_id = ? AND kind = 'bump'", [A]);
  assert.equal(await run(), 0);
  await db.run("UPDATE creator_items SET live = 1 WHERE account_id = ? AND kind = 'bump'", [A]);
  assert.equal((await accounts.getAccount(A))!.ai_enabled, 0);
  assert.equal(await run(), 1);
});

test("with bumps on auto-send the bump is queued with a random wait; a paused account keeps it a draft, and so do bumps on draft while replies are on auto-send", async () => {
  const wait = () => db.all<{ status: string; decision: string | null; next_attempt_at: number; created_at: number }>("SELECT status, decision, next_attempt_at, created_at FROM outbox WHERE account_id = ? AND campaign = 'bump'", [A]);
  await accounts.setSendModes(A, "auto", "draft");
  await reset();
  await fan("a0", 30);
  assert.equal(await run(), 1);
  assert.equal((await wait())[0].status, "draft");
  await accounts.setSendModes(A, "draft", "auto");
  await reset();
  await fan("a1", 30);
  assert.equal(await run(), 1);
  const [q] = await wait();
  assert.deepEqual([q.status, q.decision], ["queued", "auto"]);
  assert.ok(q.next_attempt_at - q.created_at >= 20_000, "never an instant send");
  await reset();
  await db.run("UPDATE accounts SET auto_paused_at = ?, auto_pause_reason = 'test' WHERE account_id = ?", [T, A]);
  await fan("a2", 30);
  assert.equal(await run(), 1);
  assert.equal((await wait())[0].status, "draft");
  await db.run("UPDATE accounts SET bump_mode = 'draft', auto_paused_at = NULL WHERE account_id = ?", [A]);
});

test("on auto-send bumps leave spread over the time to the next check, and stop at the day's limit", async () => {
  await reset();
  await accounts.saveSettings(A, JSON.stringify({ ...defaultSettings("Bump"), autoLimits: { delayMinSec: 0, delayMaxSec: 0, perDay: 30, perFanPerHour: 8 } }), false, "draft");
  await accounts.setSendModes(A, "draft", "auto");
  for (let i = 0; i < 40; i++) await fan(`d${i}`, 30 + i);
  assert.equal(await run(), 25);
  const waits = (await db.all<{ w: number }>("SELECT next_attempt_at - created_at AS w FROM outbox WHERE account_id = ? ORDER BY next_attempt_at", [A])).map((r) => r.w);
  assert.ok(waits[24]! - waits[0]! > 4 * 60_000, "not a burst");
  assert.equal(await run(), 5); // 30 a day
  assert.equal(await run(), 0);
  await accounts.setSendModes(A, "draft", "draft");
});

test("'Exclude fans from Bump': new fans, old fans and listed fans get none, and nobody whose subscription ended does", async () => {
  await reset();
  const list = async (name: string) => { await creator.createItem(A, "fanlist", true, { name, ofId: null, count: 0 }); return (await creator.itemsOf(A, "fanlist")).at(-1)!.id; };
  const vip = await list("VIP");
  await creator.updateTargeting(A, { bump: { newFans: { on: true, days: 7 }, oldFans: { on: true, days: 100 }, excludeLists: [vip] } });
  const subscribed = async (id: string, days: number, endsIn = 10) => { await fan(id, 30); await db.run("UPDATE fans SET subscribed_at = ?, expires_at = ? WHERE account_id = ? AND fan_id = ?", [T - days * DAY, T + endsIn * DAY, A, id]); };
  await subscribed("x-new", 2);
  await subscribed("x-old", 200);
  await subscribed("x-vip", 30);
  await db.run("INSERT INTO creator_list_members (list_id, fan_id) VALUES (?, 'x-vip')", [vip]);
  await subscribed("x-gone", 30, -1);
  await subscribed("x-fine", 30);
  await fan("x-unknown", 30); // no date read yet: not excluded, like the rules for chats
  assert.equal(await run(), 2);
  assert.deepEqual((await drafts()).map((d) => d.fan_id), ["x-fine", "x-unknown"]);
  await creator.updateTargeting(A, { bump: {} });
});

test("fans who had every bump already do not keep the others from getting one", async () => {
  await reset();
  const texts = (await creator.itemsOf(A, "bump")).map((b) => b.data.message);
  for (let i = 0; i < 30; i++) { // the 30 most recent chats: bumped long ago with every text
    await fan(`h${i}`, 25);
    for (const t of texts) await db.run("INSERT INTO outbox (id, account_id, fan_id, text, source, status, created_at, updated_at, campaign) VALUES (?, ?, ?, ?, 'assistant', 'sent', ?, ?, 'bump')", [crypto.randomUUID(), A, `h${i}`, t.replace("{name}", `Fan h${i}`), T - 20 * DAY, T - 20 * DAY]);
  }
  await fan("last", 40);
  assert.equal(await run(), 1);
  assert.equal((await drafts()).find((d) => d.status === "draft")!.fan_id, "last");
});

test("a bump dropped because the chat went to a person does not start the cooldown; one a person rejected does", async () => {
  await reset();
  await fan("r1", 30);
  await fan("r2", 30);
  await db.run("INSERT INTO outbox (id, account_id, fan_id, text, source, status, error, created_at, updated_at, campaign) VALUES ('11111111-1111-1111-1111-111111111111', ?, 'r1', 'x', 'assistant', 'rejected', 'fan handed to human', ?, ?, 'bump')", [A, T, T]);
  await db.run("INSERT INTO outbox (id, account_id, fan_id, text, source, status, error, created_at, updated_at, campaign) VALUES ('22222222-2222-2222-2222-222222222222', ?, 'r2', 'y', 'assistant', 'rejected', NULL, ?, ?, 'bump')", [A, T, T]);
  assert.equal(await run(), 1);
  assert.deepEqual((await drafts()).filter((d) => d.status === "draft").map((d) => d.fan_id), ["r1"]);
});
