import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeAppPool, startTestDb } from "../../support/pgserver.ts";

const pg = await startTestDb();
process.env.DATABASE_URL = pg.url;
process.env.DB_POOL_MAX = "1";
process.env.APP_SECRET ||= "ab".repeat(32);
process.env.AI_PROVIDER = "ollama"; // something to write with, so "Handle chats" may be switched on (nothing calls it here)
const { db } = await import("../../../src/lib/db.ts");
const { encrypt } = await import("../../../src/lib/crypto.ts");
const users = await import("../../../src/features/auth/queries.ts");
const accounts = await import("../../../src/features/accounts/queries.ts");
const accountSvc = await import("../../../src/features/accounts/service.ts");
const { parseSettings, defaultSettings } = await import("../../../src/features/accounts/schema.ts");
const creatorSvc = await import("../../../src/features/creator/service.ts");
const store = await import("../../../src/features/assistant/queries.ts");
const inboxQ = await import("../../../src/features/inbox/queries.ts");
const { checkBreaker, guardAuto, hitsAvoidWord, randomWaitMs } = await import("../../../src/features/assistant/service.ts");

after(async () => {
  await closeAppPool();
  await pg.stop();
});

const user = await users.insertUser("guard@example.com", "x");
await accounts.insertConnection(user.id, { keyEnc: encrypt("ofmapi_test_key_000000000000"), last4: "0000", teamName: null, teamSlug: null, credits: null, webhookToken: "g".repeat(24), webhookSecretEnc: encrypt("s") });
const A = "acct_guard";
await accounts.insertAccount(A, user.id, "guard", "Guard", "{}");
await db.run("INSERT INTO fans (account_id, fan_id, username, name) VALUES (?, ?, ?, ?)", [A, "1", "u1", "Sam"]);

const configure = async (mode: "draft" | "auto", patch: Record<string, unknown> = {}, handleChats = true) => {
  const s = { ...defaultSettings("Guard"), menu: [{ item: "set", price: 15 }], ...patch };
  await accounts.saveSettings(A, JSON.stringify(s), handleChats, mode);
};
const item = async (text: string, campaign?: "bump" | "tip") => {
  const id = await store.createOutboxItem(A, "1", text, "assistant", "queued", null, null, { decision: "auto", campaign });
  return (await store.getOutboxItem(id))!;
};
const guard = async (text: string, campaign?: "bump" | "tip") => guardAuto(await item(text, campaign), (await accounts.getAccount(A))!);

test("a wait is always inside the account's range, never instant by default", () => {
  assert.equal(randomWaitMs({ delayMinSec: 20, delayMaxSec: 60 }, () => 0), 20_000);
  assert.equal(randomWaitMs({ delayMinSec: 20, delayMaxSec: 60 }, () => 1), 60_000);
});

test("settings saved before autoLimits existed keep everything else and get the default limits", () => {
  const old = JSON.stringify({ name: "Old", persona: "warm", menu: [{ item: "set", price: 15 }], rules: ["be kind"], humanSpendThreshold: 50 });
  const s = parseSettings(old);
  assert.equal(s.name, "Old");
  assert.deepEqual(s.menu, [{ item: "set", price: 15 }]);
  assert.deepEqual(s.autoLimits, { delayMinSec: 20, delayMaxSec: 60, perDay: 200, perFanPerHour: 8 });
});

test("avoid words match whole words and phrases in any case, not parts of other words", () => {
  assert.equal(hitsAvoidWord("I am in Class today", ["class"]), "class");
  assert.equal(hitsAvoidWord("a big assignment", ["ass"]), null);
  assert.equal(hitsAvoidWord("let's meet up later", ["meet up"]), "meet up");
  assert.equal(hitsAvoidWord("fine", []), null);
});

test("the guard lets a clean auto reply through", async () => {
  await configure("auto");
  assert.equal(await guard("hey Sam, the set is $15 and it has 20 photos"), null);
});

test("the guard turns an auto reply back into a draft for each reason", async () => {
  await configure("draft");
  assert.match((await guard("hi there"))!, /switched off/);

  await configure("auto");
  assert.match((await guard("what is the price? it is $99"))!, /not on the menu/);
  assert.match((await guard("x".repeat(1001)))!, /Too long/);

  await creatorSvc.updateBio(A, { avoid_words: ["meet up"] });
  assert.match((await guard("let's meet up soon"))!, /avoid: "meet up"/);

  await inboxQ.addMessage(A, "1", "out", "assistant", "you are so sweet, tell me more about your day");
  assert.match((await guard("you are so sweet, tell me more about your day"))!, /Repeats/);
});

test("each switch stops its own messages: 'Handle chats' the replies, 'Bump fans' the bumps, and Jazz off both", async () => {
  await configure("auto");
  await accounts.setSendModes(A, "auto", "auto");
  await creatorSvc.updateFlags(user.id, A, { bump: true });
  assert.deepEqual([await guard("a reply"), await guard("a bump", "bump"), await guard("a thank you", "tip")], [null, null, null]);

  await creatorSvc.updateFlags(user.id, A, { handleChats: false });
  assert.match((await guard("a reply"))!, /switched off while this waited/);
  assert.equal(await guard("a bump", "bump"), null);

  await creatorSvc.updateFlags(user.id, A, { handleChats: true, bump: false });
  assert.equal(await guard("a reply"), null);
  assert.match((await guard("a bump", "bump"))!, /switched off/);
  assert.match((await guard("a thank you", "tip"))!, /switched off/);

  await creatorSvc.updateFlags(user.id, A, { bump: true, enabled: false });
  assert.match((await guard("a reply"))!, /switched off/);
  assert.match((await guard("a bump", "bump"))!, /switched off/);
  await creatorSvc.updateFlags(user.id, A, { enabled: true });

  // the modes are apart too: one on Draft holds only its own
  await accounts.setSendModes(A, "draft", "auto");
  assert.match((await guard("a reply"))!, /switched off/);
  assert.equal(await guard("a bump", "bump"), null);
  await accounts.setSendModes(A, "auto", "draft");
  assert.equal(await guard("a reply"), null);
  assert.match((await guard("a bump", "bump"))!, /switched off/);

  // one chat may differ from the account, both ways; a hand-off to a person stops its auto-send, and it is still chosen when the chat comes back
  await inboxQ.setChatMode(A, "1", "draft");
  assert.match((await guard("a reply"))!, /switched off/);
  await accounts.setSendModes(A, "draft", "draft");
  await inboxQ.setChatMode(A, "1", "auto");
  assert.equal(await guard("a reply"), null);
  assert.equal(await inboxQ.hasAutoChats(A), true);
  await inboxQ.setFanMode(A, "1", "human", "tip $5");
  assert.match((await guard("a reply"))!, /switched off/);
  assert.equal(await inboxQ.hasAutoChats(A), false);
  await inboxQ.setFanMode(A, "1", "assistant", null);
  assert.equal(await guard("a reply"), null);
  await creatorSvc.updateFlags(user.id, A, { handleChats: false }); // the account off, this one chat on
  await inboxQ.setChatAi(A, "1", true);
  await inboxQ.setChatMode(A, "1", "auto");
  assert.equal(await guard("a reply"), null);
  await inboxQ.clearChatAi(A);
  assert.match((await guard("a reply"))!, /switched off/);
});

test("a paused account never sends by itself, and resuming lets it again", async () => {
  await configure("auto");
  assert.equal(await accountSvc.pauseAuto(A, "testing the switch", 1), true);
  assert.equal(await accountSvc.pauseAuto(A, "second reason", 1), false); // already paused: the first reason stays
  assert.match((await guard("hello"))!, /paused: testing the switch/);
  assert.equal(await accountSvc.resumeAuto(A, 1), true);
  assert.equal(await guard("hello again"), null);
});

test("the daily limit counts only replies Jazz sent without approval, and stops the next one", async () => {
  await configure("auto", { autoLimits: { delayMinSec: 0, delayMaxSec: 0, perDay: 2, perFanPerHour: 8 } });
  const now = Date.now();
  const sent = (id: string, approvedBy: number | null, age: number) => db.run("INSERT INTO outbox (id, account_id, fan_id, text, source, status, approved_by, created_at, updated_at) VALUES (?, ?, '1', 't', 'assistant', 'sent', ?, ?, ?)", [id, A, approvedBy, now - age, now - age]);
  await sent("d1", null, 1000);
  await sent("d2", 5, 1000); // a person approved this one: not counted
  assert.equal(await guard("one more"), null);
  await sent("d3", null, 2000);
  assert.match((await guard("and another"))!, /Daily auto-send limit reached \(2\)/);
  await accounts.setSendModes(A, "auto", "auto");
  assert.equal(await guard("a bump", "bump"), null); // bumps have a day's limit of their own: many bumps never silence the replies, or the other way round
  await db.run("UPDATE outbox SET updated_at = ? WHERE id IN ('d1', 'd3')", [now - 25 * 3_600_000]); // older than a day: no longer counted
  assert.equal(await guard("tomorrow"), null);
});

test("the circuit breaker pauses auto-send after three bad sends in ten minutes, and tells the owner", async () => {
  await configure("auto");
  await accounts.clearAutoPaused(A);
  await checkBreaker(A);
  assert.equal((await accounts.getAccount(A))?.auto_paused_at ?? null, null); // nothing wrong yet
  const now = Date.now();
  for (const id of ["b1", "b2", "b3"]) {
    await db.run("INSERT INTO outbox (id, account_id, fan_id, text, source, status, created_at, updated_at) VALUES (?, ?, '1', 't', 'assistant', 'failed', ?, ?)", [id, A, now, now]);
  }
  await checkBreaker(A);
  const a = await accounts.getAccount(A);
  assert.ok(a?.auto_paused_at);
  assert.equal(a?.auto_paused_by, null); // the system did it
  assert.match(a?.auto_pause_reason ?? "", /3 sends went wrong/);
  const log = await accountSvc.teamActivity(user.id);
  assert.deepEqual([log[0]?.action, log[0]?.severity, log[0]?.accountId], ["auto.paused", "critical", A]);
});

test("a draft the guard stopped keeps its reason and is no longer queued", async () => {
  const it = await item("hello");
  await store.markDraft(it.id, "Mentions a price that is not on the menu.");
  const after = (await store.getOutboxItem(it.id))!;
  assert.deepEqual([after.status, after.error], ["draft", "Mentions a price that is not on the menu."]);
});

test("shadow mode counts drafts the checks would have let go, and what the team did with them", async () => {
  const draft = (text: string, wouldAuto: boolean | undefined) => store.createOutboxItem(A, "1", text, "assistant", "draft", null, null, { decision: "draft", wouldAuto });
  const same = await draft("shadow one", true);
  const edited = await draft("shadow two", true);
  const rejected = await draft("shadow three", true);
  await draft("shadow four", true); // still waiting
  await draft("shadow five", false); // the checks would have stopped it: not counted as one Jazz could send alone
  await draft("not a shadow draft", undefined);
  await store.approveDraft(same, null, user.id);
  await store.approveDraft(edited, "shadow two, my words", user.id);
  await store.rejectItem(rejected);
  assert.deepEqual(await store.shadowCounts(A, 0), { drafts: 5, would: 4, same: 1, edited: 1, rejected: 1, open: 1 });
});
