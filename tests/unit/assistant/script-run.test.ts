// A creator's script in a real chat: its steps go out one by one, word for word, without the AI where the step says so.
import assert from "node:assert/strict";
import { after, beforeEach, test } from "node:test";
import { startFakeOfmapi } from "../../support/fakeofmapi.ts";
import { closeAppPool, startTestDb } from "../../support/pgserver.ts";

const pg = await startTestDb();
const sends: { text: string; price?: number; media: number }[] = [];
let reply = ""; // what the model writes; empty = its limit is used up
let first = ""; // what it writes on the first call only, when set
let calls = 0;
let picks = 0; // the script the model says fits
let prompt = ""; // the last thing the model was asked
let asked: string[] = []; // the events the webhook was last changed to
let endsAt = ""; // the end date OnlyFans gives for the fan
const fake = await startFakeOfmapi([], 3, (req, url, json) => {
  if (url.pathname.endsWith("/chat/completions")) {
    calls++;
    const text = first || reply;
    first = "";
    prompt = "";
    req.on("data", (c) => (prompt += c));
    return text ? json(200, { choices: [{ message: { content: JSON.stringify({ intent: "buying", needs_human: false, handoff_reason: "", reply: text, summary: "", bio_field: "none", script: picks }) } }], usage: { prompt_tokens: 1, completion_tokens: 1 } }) : json(429, {}), true;
  }
  if (req.method === "GET" && url.pathname.endsWith("/fans") && url.searchParams.has("query")) return json(200, { fans: [{ id: 777, username: "u777", subscriptionExpiresAt: endsAt }] }), true;
  if (req.method === "GET" && /\/conversations\/777$/.test(url.pathname)) return json(200, { messages: [], cursor: null, hasMore: false }), true;
  if (req.method === "PATCH" && url.pathname.endsWith("/webhooks/wh1")) {
    let raw = "";
    req.on("data", (c) => (raw += c)).on("end", () => { asked = JSON.parse(raw).events; json(200, {}); });
    return true;
  }
  if (req.method !== "POST" || !/\/conversations\/777\/messages$/.test(url.pathname)) return false;
  let raw = "";
  req.on("data", (c) => (raw += c)).on("end", () => {
    const b = JSON.parse(raw);
    json(200, { id: 5000 + sends.push({ text: b.text, price: b.price, media: b.media?.length ?? 0 }) });
  });
  return true;
});
process.env.DATABASE_URL = pg.url;
process.env.OFMAPI_BASE_URL = fake.base;
process.env.VENICE_BASE_URL = fake.base;
delete process.env.AI_PROVIDER;
process.env.DB_POOL_MAX = "1";
process.env.APP_SECRET ||= "ab".repeat(32);
const { db } = await import("../../../src/lib/db.ts");
const { encrypt } = await import("../../../src/lib/crypto.ts");
const users = await import("../../../src/features/auth/queries.ts");
const accounts = await import("../../../src/features/accounts/queries.ts");
const { defaultSettings } = await import("../../../src/features/accounts/schema.ts");
const creator = await import("../../../src/features/creator/service.ts");
const inboxQ = await import("../../../src/features/inbox/queries.ts");
const store = await import("../../../src/features/assistant/queries.ts");
const inbox = await import("../../../src/features/inbox/service.ts");
const { runExpiredScripts, runWorkerTick, startAssistant } = await import("../../../src/features/assistant/service.ts");
startAssistant({ loop: false });
after(async () => {
  await fake.stop();
  await closeAppPool();
  await pg.stop();
});

const user = await users.insertUser("script@example.com", "x");
await accounts.insertConnection(user.id, { keyEnc: encrypt("ofmapi_test_key_000000000000"), last4: "0000", teamName: null, teamSlug: null, credits: null, webhookToken: "t".repeat(24), webhookSecretEnc: encrypt("s") });
await accounts.saveAiKey(user.id, encrypt("venice_test_key"), "0000", null);
const A = "acct_script";
await accounts.insertAccount(A, user.id, "script", "Script", "{}");
await creator.updateFlags(user.id, A, { enabled: true });
const product = async (name: string, price: number, media: string, progression: number) => {
  await creator.createItem(A, "product", true, { name, price, description: "", tags: [], progression, bundle: false, media: [{ id: media, type: "photo" }] });
  return (await creator.itemsOf(A, "product")).at(-1)!.id;
};
const small = await product("Stories set", 9.99, "11", 1);
await product("Boobs set", 14.99, "22", 2);
const STEPS = ["I get it babe, no pressure at all 💕", "this one is a smaller set if you want to start there", "or I can save the full one for you until payday 😘"];
await creator.createItem(A, "script", true, { name: "Price objection", trigger: "too expensive", startsOn: "keywords", keywords: ["too expensive"], steps: STEPS, stepOptions: [{ mode: "exact" }, { mode: "rewrite", productId: small, afterReply: false, waitMinutes: 1 }, { mode: "rewrite" }], exitOn: true, exitLimit: 2, expiresHours: 24 });
await creator.createItem(A, "script", true, { name: "Content", trigger: "asks for content", startsOn: "content", steps: ["offer what fits"], stepOptions: [{ mode: "rewrite", productId: 0 }] });

let n = 0;
const at = () => Date.now() + ++n; // every message a moment after the last
const says = async (text: string) => {
  await inboxQ.addMessage(A, "777", "in", "fan", text, { ofId: `in${n}`, createdAt: at() });
  await store.scheduleReply(A, "777", 0);
};
const tick = async () => { await runWorkerTick(); await runWorkerTick(); };
/** One minute passes for the script. */
const minute = async () => {
  await db.run("UPDATE outbox SET updated_at = updated_at - 61000 WHERE account_id = ?", [A]);
  await db.run("UPDATE script_runs SET run_at = 1 WHERE run_at IS NOT NULL");
  await tick();
};
const drafts = () => db.all<{ id: string; text: string }>("SELECT id, text FROM outbox WHERE account_id = ? AND status = 'draft'", [A]);
beforeEach(async () => {
  for (const t of ["outbox", "script_runs", "script_taken", "reply_jobs", "messages", "fans"]) await db.run(`DELETE FROM ${t}`);
  await db.run("INSERT INTO fans (account_id, fan_id, username, name) VALUES (?, '777', 'u777', 'Sam')", [A]);
  await db.run("DELETE FROM creator_items WHERE data->>'name' LIKE 'Event%'");
  sends.length = 0; calls = 0; reply = first = ""; picks = 0; endsAt = "";
  await accounts.saveSettings(A, JSON.stringify({ ...defaultSettings("Script"), autoLimits: { delayMinSec: 0, delayMaxSec: 0, perDay: 200, perFanPerHour: 20 } }), true, "auto");
});

test("the steps go out one by one: the first word for word without the AI, the second a minute later with its set, the third after his answer", async () => {
  await says("too expensive");
  await tick();
  assert.deepEqual(sends, [{ text: STEPS[0], price: undefined, media: 0 }]);
  assert.equal(calls, 0);
  await tick();
  assert.equal(sends.length, 1, "the second step waits for its minute");

  await minute(); // the AI's limit is used up: the set still goes out, with a plain line
  assert.equal(sends.length, 2);
  assert.deepEqual([sends[1]!.price, sends[1]!.media], [9.99, 1]);
  assert.match(sends[1]!.text, /Stories set for \$9\.99/);
  await minute();
  assert.equal(sends.length, 2, "the third step waits for the fan");

  reply = "I'll keep it for you till payday then 😘";
  await says("hmm maybe later");
  await tick();
  assert.equal(sends[2]!.text, reply);
  assert.equal((await store.scriptRun(A, "777"))!.done, true);

  reply = "aww I hear you babe 💕";
  await says("too expensive"); // again: he has been through it, so Jazz answers
  await tick();
  assert.equal(sends[3]!.text, reply);

  await store.resetScripts(A, "777"); // a test chat starts over, and the repeat check lets her own words through
  await says("too expensive");
  await tick();
  assert.equal(sends[4]!.text, STEPS[0]);
});

test("a rewritten step keeps what the step says: a mere reaction is asked again, and a long one is not cut to the reaction", async () => {
  await says("too expensive");
  await tick();
  await minute();
  calls = 0;
  first = "taking your time? 😜";
  reply = "taking your time? 😜\nno rush babe, I can save the full one for you until payday if you want";
  await says("hmm");
  await tick();
  assert.equal(calls, 2);
  assert.match(sends[2]!.text, /payday/);
});

test("a price question, a named set and a serious message do not get a script step", async () => {
  await says("too expensive");
  await tick();
  await minute();
  reply = "it's $9.99 babe, want it?";
  await says("how much is it?");
  await tick();
  assert.equal(sends[2]!.text, reply);
  assert.equal((await store.scriptRun(A, "777"))!.step, 2, "the script waits at its step");

  reply = "here is my Boobs set for you, $14.99 😘";
  await says("send me your boobs set");
  await tick();
  assert.equal(sends[3]!.price, 14.99);
  assert.equal(await store.scriptRun(A, "777"), undefined);

  await store.resetScripts(A, "777");
  await says("too expensive");
  await tick();
  await minute();
  const before = sends.length;
  reply = "";
  await says("I want a refund");
  await tick();
  assert.equal(sends.length, before);
  assert.equal(await store.scriptRun(A, "777"), undefined);
});

test("on Draft each step waits for a person, and the next one is made only after it was sent", async () => {
  await accounts.setSendModes(A, "draft", "draft");
  await says("too expensive");
  await tick();
  const [first] = await drafts();
  assert.equal(first!.text, STEPS[0]);
  await minute();
  assert.deepEqual((await drafts()).map((d) => d.id), [first!.id]);
  await store.approveDraft(first!.id, null, user.id);
  await tick();
  assert.equal(sends.length, 1);
  await minute();
  assert.match((await drafts())[0]!.text, /Stories set/);
  assert.equal(sends.length, 1);
});

test("a person taking the chat ends the script; a set he already bought is not offered again", async () => {
  await says("too expensive");
  await tick();
  await inboxQ.setFanMode(A, "777", "human", "taken over from dashboard");
  assert.equal(await store.scriptRun(A, "777"), undefined);
  await minute();
  assert.equal(sends.length, 1);

  await inboxQ.setFanMode(A, "777", "assistant", null);
  await store.resetScripts(A, "777");
  reply = "you already have that one babe 😘";
  await inboxQ.addMessage(A, "777", "out", "human", "set", { ofId: "b1", createdAt: at(), price: 9.99, opened: true, media: [{ id: "11", type: "photo", url: "", locked: false, price: 0 }] });
  await says("too expensive");
  await tick();
  assert.deepEqual([sends.length, sends[1]!.text], [2, reply], "a script with a set he has does not start");
});

test("asking for content starts the content script with the set that fits", async () => {
  await says("got any pics?");
  await tick();
  assert.deepEqual([sends[0]!.price, sends[0]!.media], [9.99, 1]);
});

test("asking for something in particular gets the set that has it, or no script at all", async () => {
  reply = "mm not that one babe, but tell me more 😏";
  await says("do you have a feet video?");
  await tick();
  assert.deepEqual([sends[0]!.text, sends[0]!.price], [reply, undefined], "nothing she sells fits: Jazz answers, no set goes out");

  await creator.createItem(A, "product", true, { name: "Pedi day", price: 12, description: "", tags: ["feet", "toes"], progression: 3, bundle: false, media: [{ id: "33", type: "video" }] });
  const pedi = (await creator.itemsOf(A, "product")).at(-1)!.id;
  await says("any feet pics?");
  await tick();
  assert.equal(sends[1]!.price, 12);
  await creator.removeItem(A, pedi);
});

test("the next version of a script comes only after its wait, and once", async () => {
  const first = (await creator.itemsOf(A, "script")).find((s) => s.data.name === "Price objection")!;
  await creator.createItem(A, "script", true, { ...first.data, name: "Price objection 2", versionOf: first.id, gapDays: 7, steps: ["okay, something softer then 💕"], stepOptions: [{ mode: "exact" }] });
  const second = (await creator.itemsOf(A, "script")).at(-1)!.id;
  await says("too expensive");
  await tick();
  assert.equal(sends[0]!.text, STEPS[0]);
  await store.endScript(A, "777");
  const days = (n: number) => db.run("UPDATE script_taken SET at = at - ?", [n * 86_400_000]);

  reply = "I hear you babe";
  await days(6);
  await says("too expensive");
  await tick();
  assert.equal(sends[1]!.text, reply);

  await days(2);
  await says("still too expensive");
  await tick();
  assert.equal(sends[2]!.text, "okay, something softer then 💕");

  reply = "no rush at all 😘";
  await days(30);
  await says("too expensive babe");
  await tick();
  assert.equal(sends[3]!.text, reply);
  await creator.removeItem(A, second);
});

// ---- scripts that start on something the fan does, through the real webhook
const event = (name: string, payload: Record<string, unknown> = {}) => inbox.handleWebhook(user.id, { event: name, event_id: `ev${++n}`, account_id: A, payload: { fan: { id: 777, username: "u777", name: "Sam" }, ...payload } }, `ev${n}`);
const starts = async (startsOn: string, steps = [`${startsOn} one {name}`, `${startsOn} two`], stepOptions: object[] = steps.map(() => ({ mode: "exact" }))) => {
  await creator.createItem(A, "script", true, { name: `Event ${startsOn}`, trigger: startsOn, startsOn, steps, stepOptions });
  return (await creator.itemsOf(A, "script")).at(-1)!.id;
};
const mode = async () => (await inboxQ.getFan(A, "777"))!.mode;

for (const [on, hook] of [["subscribe", "subscriptions.new"], ["resubscribe", "subscriptions.renewed"], ["online", "users.online"], ["like", "posts.liked"]] as const) {
  test(`${hook} starts a "${on}" script: the first step by itself, the next after his answer, and only once`, async () => {
    await starts(on);
    await event(hook);
    await tick();
    assert.deepEqual(sends.map((s) => s.text), [`${on} one Sam`]);
    await says("hey");
    await tick();
    assert.equal(sends[1]!.text, `${on} two`);
    await event(hook);
    await tick();
    assert.equal(sends.length, 2);
  });
}

test("a new subscriber we never saw gets the script too, and shows up in the inbox", async () => {
  await db.run("DELETE FROM fans");
  await starts("subscribe");
  await event("subscriptions.new", { price: 0, is_trial: false });
  await tick();
  assert.equal(sends[0]!.text, "subscribe one Sam");
  assert.equal((await db.one<{ has_chat: boolean }>("SELECT has_chat FROM fans WHERE fan_id = '777'"))!.has_chat, true);
});

for (const [on, hook] of [["tip", "tips.received"], ["buy", "messages.ppv.unlocked"]] as const) {
  test(`${hook} starts a "${on}" script: one step, and the chat is still a person's`, async () => {
    await starts(on);
    await event(hook, { amount: 20 });
    assert.equal(await mode(), "human");
    await tick();
    assert.deepEqual(sends.map((s) => s.text), [`${on} one Sam`]);
    reply = "Jazz must not answer";
    await says("you are welcome");
    await tick();
    assert.equal(sends.length, 1);
    assert.equal(await mode(), "human");
  });
}

test("'Keep Jazz on after a payment': the whole buy script goes out, it takes over from a waiting one, and a person taking the chat still stops it", async () => {
  await creator.updateAdvanced(A, { afterPayment: "jazz" });
  try {
    await says("too expensive");
    await tick();
    await starts("buy", ["buy one {name}", "buy two"]);
    await event("messages.ppv.unlocked", { amount: 20 });
    assert.equal(await mode(), "assistant");
    await tick();
    assert.deepEqual(sends.map((s) => s.text), [STEPS[0], "buy one Sam"]);
    await minute();
    assert.equal(sends.length, 2, "the old script's timed step is gone");
    await says("you are welcome");
    await tick();
    assert.equal(sends[2]!.text, "buy two");

    await starts("tip", ["tip one", "tip two"]);
    await event("tips.received", { amount: 5 });
    await tick();
    await inbox.recordHumanReply(A, "777", "9001", "hey its me");
    await says("hi");
    await tick();
    assert.equal(sends.length, 4);
  } finally {
    await creator.updateAdvanced(A, {});
  }
});

test("'Keep Jazz on after a payment' with no script for it: Jazz thanks him once; a chat Jazz does not answer goes to a person", async () => {
  await creator.updateAdvanced(A, { afterPayment: "jazz" });
  try {
    reply = "omg thank you babe, you made my day";
    await event("tips.received", { amount: 5 });
    await db.run("UPDATE reply_jobs SET run_at = 1");
    await tick();
    assert.deepEqual(sends.map((s) => s.text), [reply]);
    await store.scheduleReply(A, "777", 0);
    await tick();
    assert.equal(sends.length, 1);

    await accounts.saveSettings(A, JSON.stringify(defaultSettings("Script")), false, "auto");
    await event("tips.received", { amount: 5 });
    assert.equal(await mode(), "human");
  } finally {
    await creator.updateAdvanced(A, {});
  }
});

test("the test code starts a chat over for Jazz: old words, notes, scripts and the hand-off are forgotten; without the setting it is a message like any other", async () => {
  const code = "Test@reset1";
  await says("too expensive");
  await tick();
  assert.equal(sends[0]!.text, STEPS[0]);
  await inboxQ.addFact(A, "777", { kind: "note", label: "Job", text: "plumber", source: "ai" }, 50);
  await inboxQ.setFanMode(A, "777", "human", "test");
  await says(code);
  await tick();
  assert.equal(await mode(), "human", "no setting, no reset");

  process.env.TEST_RESET_CODE = code;
  try {
    await says(code);
    await tick();
    assert.equal(await mode(), "assistant");
    assert.equal(sends.length, 1, "the code itself gets no answer");
    assert.deepEqual(await inboxQ.jazzMessages(A, "777"), []);
    asked = [];
    reply = "hey you";
    await says("hello there");
    await tick();
    assert.equal(sends[1]!.text, reply);
    assert.match(prompt, /hello there/);
    assert.doesNotMatch(prompt, /FAN: too expensive|plumber|Test@reset1/);
    await says("too expensive"); // the script starts again
    await tick();
    assert.equal(sends[2]!.text, STEPS[0]);
    assert.ok((await inboxQ.recentMessages(A, "777")).length >= 5, "nothing is deleted");
  } finally {
    delete process.env.TEST_RESET_CODE;
  }
});

test("the test code for a purchase starts the buy script once, without money; with no script Jazz thanks him", async () => {
  process.env.TEST_BUY_CODE = "Test@buy1";
  await creator.updateAdvanced(A, { afterPayment: "jazz" });
  try {
    reply = "omg thank you babe, hope you love it";
    await says("test@BUY1");
    await tick();
    await db.run("UPDATE reply_jobs SET run_at = 1");
    await tick();
    assert.deepEqual(sends.map((s) => s.text), [reply]);
    assert.doesNotMatch(prompt, /Test@buy1|made-up/i);

    await starts("buy", ["buy one {name}", "buy two"]);
    await says("Test@buy1");
    await tick();
    assert.equal(sends[1]!.text, "buy one Sam");
    await says("love it");
    await tick();
    assert.equal(sends[2]!.text, "buy two");
    assert.equal(sends.length, 3);
    const fan = (await inboxQ.getFan(A, "777"))!;
    assert.deepEqual([fan.total_spend, fan.last_paid_at, fan.mode], [0, null, "assistant"]);
  } finally {
    delete process.env.TEST_BUY_CODE;
    await creator.updateAdvanced(A, {});
  }
});

test("the test code for time: the online script starts at once in a chat that is not quiet, and only once", async () => {
  process.env.TEST_QUIET_CODE = "Test@4hours";
  try {
    await starts("online");
    reply = "hey you";
    await says("hello");
    await tick();
    await event("users.online");
    await tick();
    assert.deepEqual(sends.map((s) => s.text), [reply], "really online, but the chat is not quiet");
    await db.run("UPDATE messages SET created_at = created_at - 5000"); // the test's own clock runs a little ahead
    await inboxQ.addMessage(A, "777", "in", "fan", "test@4HOURS", { ofId: "quiet1", createdAt: Date.now() - 1 });
    await store.scheduleReply(A, "777", 0);
    await tick();
    await store.scheduleReply(A, "777", 0);
    await tick();
    assert.deepEqual(sends.map((s) => s.text), [reply, "online one Sam"]);
    assert.ok(!(await inboxQ.jazzMessages(A, "777")).some((m) => /4hours|Test code/i.test(m.text)));
  } finally {
    delete process.env.TEST_QUIET_CODE;
  }
});

test("a live event script saved earlier gets its events asked for by the worker", async () => {
  await db.run("UPDATE connections SET webhook_id = 'wh1' WHERE user_id = ?", [user.id]);
  await db.run("INSERT INTO creator_items (account_id, kind, live, data, created_at) VALUES (?, 'script', 1, ?::jsonb, 0)", [A, JSON.stringify({ name: "Event old", trigger: "", startsOn: "online", steps: ["x"] })]);
  asked = [];
  await creator.syncScriptEvents(Date.now() + 86_400_000);
  await db.run("UPDATE connections SET webhook_id = NULL WHERE user_id = ?", [user.id]);
  assert.ok(asked.includes("users.online") && asked.includes("subscriptions.new"), asked.join());
});

test("a subscription that ended starts the script, only when OnlyFans says he did not renew", async () => {
  await starts("expire");
  const check = (later: number) => runExpiredScripts(Date.now() + later);
  const ended = () => db.run("UPDATE fans SET has_chat = TRUE, expires_at = ?", [Date.now() - 60_000]);
  await ended();
  endsAt = new Date(Date.now() + 86_400_000).toISOString();
  assert.equal(await check(3_600_000), 0); // he renewed
  await ended();
  endsAt = new Date(Date.now() - 60_000).toISOString();
  assert.equal(await check(7_200_000), 1);
  await tick();
  assert.deepEqual(sends.map((s) => s.text), ["expire one Sam"]);
  assert.equal(await check(10_800_000), 0);
});

test("'Jazz decides': the script the writer picks starts instead of his reply; one the fan had, or a number that is none, does not", async () => {
  const id = await starts("jazz", ["leg day? tell me more", "send me a gym selfie"]);
  reply = "cool babe";
  picks = 999_999;
  await says("just back from the gym");
  await tick();
  picks = id;
  await says("the gym was hard today");
  await tick();
  assert.deepEqual(sends.map((s) => s.text), ["cool babe", "leg day? tell me more"]);
  await says("legs yes");
  await tick();
  assert.equal(sends[2]!.text, "send me a gym selfie");
  reply = "you train a lot";
  await says("gym again");
  await tick();
  assert.equal(sends[3]!.text, reply);
});

test("a rewritten first step works without any message of his", async () => {
  await starts("subscribe", ["welcome him and ask what brought him here"], [{ mode: "rewrite" }]);
  reply = "welcome babe, what brought you here? 😘";
  await event("subscriptions.new");
  await tick();
  assert.equal(sends[0]!.text, reply);
});

test("he did not write first, so: not in a chat that is going on, not with Jazz off or a person there, not while a draft waits, and a draft on Draft", async () => {
  await starts("online");
  await starts("subscribe");
  await inboxQ.addMessage(A, "777", "in", "fan", "hey", { ofId: "q1", createdAt: Date.now() - 3_600_000 });
  await event("users.online");
  await tick();
  assert.equal(sends.length, 0, "we spoke an hour ago");

  await db.run("DELETE FROM messages");
  await db.run("UPDATE fans SET mode = 'human'");
  await event("users.online");
  await event("subscriptions.new");
  await db.run("UPDATE fans SET mode = 'assistant'");
  await accounts.saveSettings(A, (await accounts.getAccount(A))!.settings, false, "auto");
  await event("subscriptions.new");
  await tick();
  assert.equal(sends.length, 0);

  await accounts.saveSettings(A, (await accounts.getAccount(A))!.settings, true, "draft");
  await event("subscriptions.new");
  await tick();
  assert.deepEqual([(await drafts()).map((d) => d.text), sends.length], [["subscribe one Sam"], 0]);
  await event("users.online");
  await tick();
  assert.equal((await drafts()).length, 1);
});
