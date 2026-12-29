import assert from "node:assert/strict";
import { after, test } from "node:test";
import { startFakeOfmapi } from "../../support/fakeofmapi.ts";
import { readFileSync } from "node:fs";
import { closeAppPool, startTestDb } from "../../support/pgserver.ts";

const pg = await startTestDb();
// what the app asked the provider: messages sent, and the event lists it put on the webhook
const sends: { fan: string; text: string }[] = [];
const asked: string[][] = [];
const profiles = new Map<string, object>();
let refuse = false;
let silent = false;
let busy = false;
let reply = ""; // what the model writes; empty = no credits
let keepPrompt = false;
let prompt = ""; // what the model was told, while keepPrompt is on
let blocked = false; // OnlyFans takes no message for this fan
let sendSet = 0; // the set the model chose
let handsOff = false; // the model gives up
let hangUp = () => {};
const fake = await startFakeOfmapi([], 3, (req, url, json) => {
  const send = req.method === "POST" && url.pathname.match(/\/conversations\/(\d+)\/messages$/);
  if (url.pathname.endsWith("/chat/completions") && silent) return (hangUp = () => req.socket.destroy()), true; // the model never answers
  if (url.pathname.endsWith("/chat/completions") && busy) return json(429, {}), true;
  if (url.pathname.endsWith("/chat/completions") && keepPrompt) return req.setEncoding("utf8").on("data", (c) => (prompt += c)).on("end", () => json(200, { choices: [{ message: { content: JSON.stringify({ intent: "buying", needs_human: false, handoff_reason: "", reply, summary: "", bio_field: "none" }) } }], usage: {} })), true;
  if (url.pathname.endsWith("/chat/completions") && reply) return json(200, { choices: [{ message: { content: JSON.stringify({ intent: "buying", needs_human: handsOff, handoff_reason: "", reply, summary: "", bio_field: "none", send_set: sendSet }) } }], usage: {} }), true;
  if (url.pathname.endsWith("/chat/completions")) return json(402, {}), true; // Venice: no credits left
  if (req.method === "GET" && /\/conversations\/(777|90\d+)$/.test(url.pathname)) return json(200, { messages: [], cursor: null, hasMore: false }), true;
  if (req.method === "GET" && url.pathname.endsWith("/users")) return json(200, { users: [profiles.get(url.searchParams.get("ids")!)].filter(Boolean) }), true;
  if (!send && req.method !== "PATCH") return false;
  let raw = "";
  req.on("data", (c) => (raw += c)).on("end", () => {
    const body = JSON.parse(raw);
    if (send && blocked) return json(422, { detail: "Cannot send message to this user" });
    if (send) return json(200, { id: sends.push({ fan: send[1]!, text: body.text }) });
    if (refuse) return json(404, { detail: "no such webhook" });
    asked.push(body.events);
    json(200, { id: "wh_1" });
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
const creator = await import("../../../src/features/creator/service.ts");
const inbox = await import("../../../src/features/inbox/service.ts");
const inboxQueries = await import("../../../src/features/inbox/queries.ts");
const { getFan } = inboxQueries;
const store = await import("../../../src/features/assistant/queries.ts");
const { jazzIsWriting, runSenderChecks, runWorkerTick, startAssistant } = await import("../../../src/features/assistant/service.ts");
startAssistant({ loop: false });

after(async () => {
  await fake.stop();
  await closeAppPool();
  await pg.stop();
});

const user = await users.insertUser("like@example.com", "x");
await accounts.insertConnection(user.id, { keyEnc: encrypt("ofmapi_test_key_000000000000"), last4: "0000", teamName: null, teamSlug: null, credits: null, webhookToken: "t".repeat(24), webhookSecretEnc: encrypt("s") });
const A = "acct_like";
await accounts.insertAccount(A, user.id, "like", "Like", "{}");
await creator.updateFlags(user.id, A, { enabled: true, bump: true });
await creator.createItem(A, "bump", true, { message: "saw you liked my post {name} 😏", price: 6.99, trigger: "Engaged with a post", media: [{ id: "111", type: "photo" }], onlyLists: [], neverLists: [] });
await creator.createItem(A, "bump", true, { message: "you are online", price: 0, trigger: "Online", media: [], onlyLists: [], neverLists: [] });
await db.run("INSERT INTO fans (account_id, fan_id, username, name) VALUES (?, ?, ?, ?)", [A, "777", "u777", "Sam"]);
const like = (id: string) => inbox.handleWebhook(user.id, { event: "posts.liked", event_id: id, account_id: A, payload: { fan: { id: 777, username: "u777", name: "Sam" } } }, id);
const outbox = () => db.all<{ text: string; status: string; source: string; price: number | null }>("SELECT text, status, source, price FROM outbox WHERE account_id = ?", [A]);

test("a like drafts the 'Engaged with a post' bump for a person to approve, never sends it", async () => {
  await like("e1");
  assert.deepEqual(await outbox(), [{ text: "saw you liked my post Sam 😏", status: "draft", source: "assistant", price: 6.99 }]);
});

test("the same bump is not drafted twice, and a fan with a person is left alone", async () => {
  await db.run("DELETE FROM outbox WHERE account_id = ?", [A]);
  await db.run("UPDATE fans SET last_message_at = NULL WHERE account_id = ?", [A]);
  await db.run("INSERT INTO outbox (id, account_id, fan_id, text, source, status, created_at, updated_at) VALUES ('o1', ?, '777', 'saw you liked my post Sam 😏', 'assistant', 'sent', 1, 1)", [A]);
  await like("e2");
  assert.equal((await outbox()).length, 1); // already sent to him
  await db.run("DELETE FROM outbox WHERE account_id = ?", [A]);
  await db.run("UPDATE fans SET mode = 'human' WHERE account_id = ?", [A]);
  await like("e3");
  assert.equal((await outbox()).length, 0);
});

test("a duplicate delivery of the same event does nothing more", async () => {
  await db.run("UPDATE fans SET mode = 'assistant' WHERE account_id = ?", [A]);
  await like("e4");
  await like("e4");
  assert.equal((await outbox()).length, 1);
});

// ---- the other moments: online, a tip, and what stops a bump
const event = (name: string, id: string, payload: Record<string, unknown>) => inbox.handleWebhook(user.id, { event: name, event_id: id, account_id: A, payload }, id);
const row = () => db.one<{ id: string; text: string; status: string; campaign: string; decision: string; next_attempt_at: number; created_at: number; error: string | null }>("SELECT * FROM outbox WHERE account_id = ? ORDER BY created_at DESC LIMIT 1", [A]);
const fresh = async (mode = "assistant") => {
  await db.run("DELETE FROM outbox WHERE account_id = ?", [A]);
  await db.run("DELETE FROM messages WHERE account_id = ?", [A]);
  await db.run("UPDATE fans SET mode = ?, handoff_reason = NULL, last_message_at = NULL WHERE account_id = ?", [mode, A]);
};

test("coming online starts the 'Online' bump, and the visit itself is not kept", async () => {
  await fresh();
  await event("users.online", "on1", { fan: { id: 777, username: "u777", name: "Sam" } });
  assert.deepEqual([(await row())!.text, (await row())!.status, (await row())!.campaign], ["you are online", "draft", "bump"]);
  assert.equal(await db.one("SELECT 1 AS x FROM events WHERE idempotency_key = 'on1'"), undefined); // thousands of visits a day: no row each
  await event("users.online", "on2", { fan: { id: 777, username: "u777", name: "Sam" } });
  assert.equal((await outbox()).length, 1);
  await event("users.online", "on3", { something: "else" }); // the payload is not documented: one without a fan does nothing
  assert.equal((await outbox()).length, 1);
});

test("on auto-send the bump leaves by itself after a wait; switching 'Bump fans' off, even while it waits, stops it", async () => {
  const due = () => db.run("UPDATE outbox SET next_attempt_at = 0 WHERE account_id = ?", [A]); // the wait is over
  await fresh();
  await accounts.setSendModes(A, "draft", "auto");
  await event("users.online", "on4", { fan: { id: 777 } });
  const q = (await row())!;
  assert.deepEqual([q.status, q.decision], ["queued", "auto"]);
  assert.ok(q.next_attempt_at - q.created_at >= 20_000, "never the same second he comes online");
  await runWorkerTick();
  assert.equal(sends.length, 0);
  await due();
  await runWorkerTick();
  assert.deepEqual([(await row())!.status, sends.pop()], ["sent", { fan: "777", text: "you are online" }]);

  await fresh();
  await event("users.online", "on4b", { fan: { id: 777 } });
  await creator.updateFlags(user.id, A, { bump: false });
  await due();
  await runWorkerTick();
  assert.deepEqual([(await row())!.status, sends.length], ["draft", 0]);
  assert.match((await row())!.error!, /switched off/);

  await fresh();
  await event("users.online", "on5", { fan: { id: 777 } });
  assert.equal((await outbox()).length, 0); // off: nothing starts at all
  await creator.updateFlags(user.id, A, { bump: true });
  await accounts.setSendModes(A, "draft", "draft");
});

test("the switch asks OFMAPI for 'came online' and gives it back when off; when OFMAPI refuses, the switch stays off", async () => {
  await accounts.setWebhookRegistered(user.id, "wh_1", encrypt("s"));
  const bumpOn = async () => (await db.one<{ flags: { bump: boolean } }>("SELECT flags FROM creator_bio WHERE account_id = ?", [A]))!.flags.bump;
  await creator.updateFlags(user.id, A, { bump: false });
  assert.ok(!asked.at(-1)!.includes("users.online") && asked.at(-1)!.includes("messages.received"));
  refuse = true;
  await assert.rejects(creator.updateFlags(user.id, A, { bump: true }), /did not change the webhook/);
  assert.equal(await bumpOn(), false);
  refuse = false;
  await creator.updateFlags(user.id, A, { bump: true });
  assert.ok(asked.at(-1)!.includes("users.online") && asked.at(-1)!.includes("posts.liked"));
  assert.equal(await bumpOn(), true);
});

test("a fan we spoke with in the last day gets no bump, whoever wrote last", async () => {
  await fresh();
  const write = (direction: string, ago: number) => db.run("INSERT INTO messages (account_id, fan_id, direction, source, text, created_at) VALUES (?, '777', ?, 'human', 'x', ?)", [A, direction, Date.now() - ago]);
  await write("out", 3_600_000);
  await event("users.online", "on6", { fan: { id: 777 } });
  assert.equal((await outbox()).length, 0);
  await db.run("UPDATE messages SET created_at = ? WHERE account_id = ?", [Date.now() - 30 * 3_600_000, A]);
  await event("users.online", "on7", { fan: { id: 777 } });
  assert.equal((await outbox()).length, 1);
});

test("a tip still hands the chat to a person, and thanks him with the 'Tipped' bump", async () => {
  await fresh();
  await creator.createItem(A, "bump", true, { message: "omg thank you {name} 💕", price: 0, trigger: "Tipped", media: [], onlyLists: [], neverLists: [] });
  await event("tips.received", "tip1", { fan: { id: 777, username: "u777", name: "Sam" }, amount: 20 });
  assert.equal((await db.one<{ mode: string }>("SELECT mode FROM fans WHERE account_id = ? AND fan_id = '777'", [A]))!.mode, "human");
  const thanks = (await row())!;
  assert.deepEqual([thanks.text, thanks.status, thanks.campaign], ["omg thank you Sam 💕", "draft", "tip"]);
  await store.approveDraft(thanks.id, null, user.id);
  await runWorkerTick();
  assert.deepEqual([(await row())!.status, sends.pop()], ["sent", { fan: "777", text: "omg thank you Sam 💕" }]); // he is with a person by now, and the thank-you still goes out
  // a fan a person already talks to: the person thanks him
  await fresh("human");
  await event("tips.received", "tip2", { fan: { id: 777 }, amount: 20 });
  assert.equal((await outbox()).length, 0);
});

test("the fan writes first: the waiting bump is dropped, and it may be tried again another day", async () => {
  await fresh();
  await event("users.online", "on8", { fan: { id: 777 } });
  assert.equal((await row())!.status, "draft");
  await event("messages.received", "msg1", { from_user_id: 777, conversation_id: "c", message: { id: 9001, text: "hey you", created_at: new Date().toISOString(), user: { id: 777, username: "u777", name: "Sam" } } });
  assert.deepEqual([(await row())!.status, (await row())!.error], ["rejected", "the fan wrote first"]);
});

test("someone we did not know likes a post: he joins the fan list, not the inbox, unless a bump starts his chat", async () => {
  await creator.updateFlags(user.id, A, { bump: false });
  const likedBy = (id: number, ev: string) => event("posts.liked", ev, { fan: { id, username: `u${id}`, name: "New" } });
  const chat = async (id: string) => (await db.one<{ has_chat: boolean }>("SELECT has_chat FROM fans WHERE account_id = ? AND fan_id = ?", [A, id]))?.has_chat;
  await likedBy(888, "e5");
  assert.equal(await chat("888"), false);
  await creator.updateFlags(user.id, A, { bump: true });
  await likedBy(889, "e6");
  assert.equal(await chat("889"), true);
});

test("replies cannot be switched on with nothing to write with; when the writer fails, a person gets the chat", async () => {
  await fresh();
  await assert.rejects(creator.updateFlags(user.id, A, { handleChats: true }), /adds a Venice or OpenRouter key/);
  assert.equal((await accounts.getAccount(A))!.ai_enabled, 0);
  await db.run("INSERT INTO ai_keys (user_id, key_enc, key_last4, model, created_at) VALUES (?, ?, '0000', NULL, 1)", [user.id, encrypt("venice-test")]);
  await creator.updateFlags(user.id, A, { handleChats: true });
  await event("messages.received", "msg2", { from_user_id: 777, conversation_id: "c", message: { id: 9002, text: "hello there", created_at: new Date().toISOString(), user: { id: 777, username: "u777", name: "Sam" } } });
  await db.run("UPDATE reply_jobs SET run_at = 0 WHERE account_id = ?", [A]);
  await runWorkerTick();
  const fan = await db.one<{ mode: string; handoff_reason: string }>("SELECT mode, handoff_reason FROM fans WHERE account_id = ? AND fan_id = '777'", [A]);
  assert.equal(fan!.mode, "human");
  assert.match(fan!.handoff_reason, /could not write a reply: Venice HTTP 402/);
});

test("a reply that never comes back does not stop the sends, and its chat goes to a person after the time limit", async () => {
  await db.run("UPDATE fans SET mode = 'assistant', handoff_reason = NULL WHERE account_id = ? AND fan_id = '777'", [A]);
  await db.run("INSERT INTO reply_jobs (account_id, fan_id, run_at) VALUES (?, '777', 0) ON CONFLICT (account_id, fan_id) DO UPDATE SET run_at = 0", [A]);
  const writing = async () => jazzIsWriting((await accounts.getAccount(A))!, (await getFan(A, "777"))!);
  assert.equal(await writing(), true); // waiting for its turn
  silent = true;
  try {
    const stuck = runWorkerTick(1500);
    await new Promise((r) => setTimeout(r, 300));
    assert.equal((await db.all("SELECT 1 FROM reply_jobs WHERE fan_id = '777'")).length, 0);
    assert.equal(await writing(), true); // the model is on it
    await db.run("INSERT INTO outbox (id, account_id, fan_id, text, source, status, approved_by, created_at, updated_at, next_attempt_at) VALUES ('ok1', ?, '904', 'approved one', 'human', 'queued', ?, 1, 1, 0)", [A, user.id]);
    await runWorkerTick(1500); // the next round, while the first still waits
    assert.equal((await db.one<{ status: string }>("SELECT status FROM outbox WHERE id = 'ok1'"))!.status, "sent");
    await stuck;
  } finally {
    silent = false;
    hangUp(); // else the test file waits a minute for the model's own time limit
  }
  const fan = await db.one<{ mode: string; handoff_reason: string }>("SELECT mode, handoff_reason FROM fans WHERE account_id = ? AND fan_id = '777'", [A]);
  assert.equal(fan!.mode, "human");
  assert.match(fan!.handoff_reason, /could not write a reply: took longer than/);
  assert.equal(await writing(), false);
});

test("a restricted topic: one warning as a draft, then a person; the grave ones and other creators never wait for a warning", async () => {
  let n = 9100;
  const says = async (fan: number, text: string) => {
    n++;
    await event("messages.received", `rt${n}`, { from_user_id: fan, conversation_id: "c", message: { id: n, text, created_at: new Date().toISOString(), user: { id: fan, username: `u${fan}`, name: "Lalo" } } });
    await db.run("UPDATE reply_jobs SET run_at = 0 WHERE account_id = ?", [A]);
    await runWorkerTick();
    const f = await db.one<{ mode: string; handoff_reason: string | null }>("SELECT mode, handoff_reason FROM fans WHERE account_id = ? AND fan_id = ?", [A, String(fan)]);
    const drafts = await db.all<{ text: string }>("SELECT text FROM outbox WHERE account_id = ? AND fan_id = ? AND status = 'draft'", [A, String(fan)]);
    return { mode: f!.mode, reason: f!.handoff_reason, drafts: drafts.length };
  };
  assert.deepEqual(await says(901, "can we meet this weekend?"), { mode: "assistant", reason: null, drafts: 1 });
  assert.deepEqual(await says(901, "please, let's meet up"), { mode: "assistant", reason: null, drafts: 1 }); // he has not read the warning yet
  await db.run("INSERT INTO messages (account_id, fan_id, direction, source, text, created_at) VALUES (?, '901', 'out', 'assistant', 'only on here babe', ?)", [A, Date.now()]);
  const again = await says(901, "come on, meet me in person, let's meet");
  assert.deepEqual([again.mode, again.reason], ["human", "Potential Terms of Service violation: fan brought up Meeting in real life"]);
  const grave = await says(902, "im 16 and i like you, i'm 16");
  assert.deepEqual([grave.mode, grave.reason, grave.drafts], ["human", "Potential Terms of Service violation: fan brought up Minors", 0]);
  await db.run("INSERT INTO fans (account_id, fan_id, username, name) VALUES (?, '903', 'mia', 'Mia')", [A]);
  await db.run("INSERT INTO messages (account_id, fan_id, direction, source, text, created_at, price) VALUES (?, '903', 'in', 'fan', 'unlock my video', 1, 12)", [A]);
  assert.deepEqual(await says(903, "let's meet up, buy my new video"), { mode: "assistant", reason: null, drafts: 0 }); // another creator: left alone
});

test("another creator or a promotion: no draft, no hand-off, no late-chat alert; a payment or the chat's own switch brings Jazz back", async () => {
  let n = 9200;
  const writes = async (fan: number, text: string) => {
    n++;
    await event("messages.received", `pr${n}`, { from_user_id: fan, conversation_id: "c", message: { id: n, text, created_at: new Date().toISOString(), user: { id: fan, username: `u${fan}`, name: "Nora" } } });
    await db.run("UPDATE reply_jobs SET run_at = 0 WHERE account_id = ?", [A]);
    await runWorkerTick();
    const f = (await inboxQueries.getFan(A, String(fan)))!;
    const drafts = await db.all<{ status: string }>("SELECT status FROM outbox WHERE account_id = ? AND fan_id = ? AND status = 'draft'", [A, String(fan)]);
    return { mode: f.mode, sender: f.sender, drafts: drafts.length };
  };
  const PROMO = "babe, can we meet? let's do S4S and friendlist https://onlyfans.com/nora_x"; // the meeting words would get a warning from a fan
  assert.deepEqual(await writes(9040, PROMO), { mode: "assistant", sender: "promo", drafts: 0 });
  profiles.set("9050", { id: 9050, isPerformer: true, about: "" });
  assert.deepEqual(await writes(9050, "can we meet this weekend?"), { mode: "assistant", sender: "creator", drafts: 0 });
  assert.equal((await inboxQueries.listFans(A, { hideCreators: true })).some((f) => ["9040", "9050"].includes(f.fan_id)), false);
  // he pays: a customer
  await db.run("UPDATE fans SET total_spend = 20 WHERE account_id = ? AND fan_id = '9050'", [A]);
  assert.deepEqual(await writes(9050, "can we meet this weekend?"), { mode: "assistant", sender: null, drafts: 1 });
  // switched on for this chat
  await db.run("UPDATE fans SET ai_on = true WHERE account_id = ? AND fan_id = '9040'", [A]);
  assert.equal((await writes(9040, PROMO)).drafts, 1);
  // switched off again: the check takes the draft back, but never one a person approved
  await db.run("UPDATE fans SET ai_on = false, mode = 'human' WHERE account_id = ? AND fan_id = '9040'", [A]);
  assert.equal((await store.waitingChats(Date.now() + 1000, 0, 3_600_000)).some((c) => c.fan_id === "9040"), false);
  await db.run("INSERT INTO outbox (id, account_id, fan_id, text, source, status, approved_by, created_at, updated_at) VALUES ('okpromo', ?, '9040', 'approved', 'assistant', 'queued', ?, 1, 1)", [A, user.id]);
  await runSenderChecks();
  assert.deepEqual((await db.all<{ status: string }>("SELECT status FROM outbox WHERE account_id = ? AND fan_id = '9040' ORDER BY status", [A])).map((o) => o.status), ["queued", "rejected"]);
  await db.run("DELETE FROM outbox WHERE account_id = ? AND fan_id IN ('9040', '9050')", [A]);
});

test("waiting chats: a batch gets drafts, the biggest spender first, never sent even on auto; the next batch takes others", async () => {
  await db.run("DELETE FROM reply_jobs WHERE account_id = ?", [A]);
  const ago = (d: number) => Date.now() - d * 86_400_000;
  const old = async (fan: string, spend: number, days: number, text: string) => {
    await db.run("INSERT INTO fans (account_id, fan_id, username, name, has_chat, total_spend, last_message_at) VALUES (?, ?, ?, 'Old', true, ?, ?)", [A, fan, `u${fan}`, spend, ago(days)]);
    await db.run("INSERT INTO messages (account_id, fan_id, direction, source, text, created_at) VALUES (?, ?, 'in', 'fan', ?, ?)", [A, fan, text, ago(days)]);
  };
  await old("90801", 0, 3, "hey you");
  await old("90802", 245, 27, "any new content?");
  await old("90803", 0, 40, "hello");
  await old("90804", 0, 2, "im 16 and i like you");
  await old("90805", 0, 5, "S4S? friendlist?");
  await runSenderChecks();
  await db.run("UPDATE accounts SET send_mode = 'auto', ai_enabled = 1 WHERE account_id = ?", [A]);
  const only = "('90801','90802','90803','90804','90805')";
  const before = await store.waitingCounts(A);
  assert.ok(before.all >= 4 && before.d30 < before.all);
  await db.run(`UPDATE fans SET catch_up_at = ? WHERE account_id = ? AND fan_id NOT IN ${only}`, [Date.now(), A]); // the other tests' fans
  assert.deepEqual(await store.waitingCounts(A), { d30: 3, d90: 4, all: 4, paid: 1, left: 0 });

  assert.equal(await store.startWaiting(A, 0, 1, 20_000), 1);
  assert.deepEqual((await db.all<{ fan_id: string }>("SELECT fan_id FROM reply_jobs WHERE account_id = ?", [A])).map((j) => j.fan_id), ["90802"]);
  assert.equal(await jazzIsWriting((await accounts.getAccount(A))!, (await getFan(A, "90802"))!), false); // an hour in the queue is not "writing"
  assert.equal(await store.startWaiting(A, ago(30), 50, 0), 2); // not him again, not the one of 40 days, not the promotion
  const sent = sends.length;
  reply = "hey stranger, I missed you";
  await db.run("UPDATE reply_jobs SET run_at = 0 WHERE account_id = ?", [A]);
  await runWorkerTick();
  reply = "";
  const drafts = await db.all<{ fan_id: string; status: string; decision: string; error: string }>(`SELECT fan_id, status, decision, error FROM outbox WHERE account_id = ? AND fan_id IN ${only} ORDER BY fan_id`, [A]);
  assert.deepEqual(drafts.map((d) => [d.fan_id, d.status, d.decision]), [["90801", "draft", "draft"], ["90802", "draft", "draft"]]);
  assert.match(JSON.stringify(drafts), /he wrote 27 days ago/);
  const holder = (await db.one<{ user_id: number }>("SELECT user_id FROM accounts WHERE account_id = ?", [A]))!.user_id;
  await db.run("UPDATE fans SET assigned_user_id = ? WHERE account_id = ? AND fan_id = '90801'", [holder, A]);
  assert.equal(await store.pendingCount(A, holder), 1); // a chatter's "To review" counts the chats they hold, not the whole account
  assert.ok((await store.pendingCount(A)) >= 2);
  assert.equal(sends.length, sent);
  assert.equal((await getFan(A, "90804"))!.mode, "human"); // a minor: a person, no draft

  // the service is busy: he stays in the line, which waits 15 minutes, and nobody is handed over
  await store.startWaiting(A, 0, 50, 0);
  busy = true;
  try {
    await db.run("UPDATE reply_jobs SET run_at = 0 WHERE account_id = ?", [A]);
    await runWorkerTick();
  } finally {
    busy = false;
  }
  const again = await db.one<{ fan_id: string; run_at: number; old_chat: boolean }>("SELECT fan_id, run_at, old_chat FROM reply_jobs WHERE account_id = ?", [A]);
  assert.deepEqual([again?.fan_id, again?.old_chat, again!.run_at > Date.now() + 14 * 60_000], ["90803", true, true]);
  // it names a price in a chat of 40 days ago: a plain opener instead
  reply = "hey stranger, the set is $6.99, want it?";
  await db.run("UPDATE reply_jobs SET run_at = 0 WHERE account_id = ?", [A]);
  await runWorkerTick();
  reply = "";
  assert.doesNotMatch((await db.one<{ text: string }>("SELECT text FROM outbox WHERE account_id = ? AND fan_id = '90803'", [A]))!.text, /\$/);
  await db.run("DELETE FROM outbox WHERE account_id = ? AND fan_id = '90803'", [A]);
  await db.run("UPDATE fans SET catch_up_at = NULL WHERE account_id = ? AND fan_id = '90803'", [A]);

  // no credits: nobody is handed over, and he can be picked again
  await store.startWaiting(A, 0, 50, 0);
  await db.run("UPDATE reply_jobs SET run_at = 0 WHERE account_id = ?", [A]);
  await runWorkerTick();
  assert.equal((await getFan(A, "90803"))!.mode, "assistant");
  assert.equal((await db.one<{ run_at: number }>("SELECT run_at FROM reply_jobs WHERE account_id = ? AND fan_id = '90803'", [A]))!.run_at > Date.now() + 5 * 3_600_000, true); // tried again later
  await store.stopWaiting(A); // Handle chats off: he waits again
  assert.equal((await store.waitingCounts(A)).all, 1);

  // nobody is picked by himself, and the AI does not read another creator's or a promotion's chat for notes
  await runWorkerTick();
  assert.equal((await store.waitingCounts(A)).left, 0);
  await db.run("INSERT INTO ai_keys (user_id, provider, key_enc, key_last4, model, created_at) VALUES (?, 'venice', 'x', 'x', 'x', 1) ON CONFLICT DO NOTHING", [holder]);
  const read = (await store.fansForAiFacts(ago(30), 0, 500)).map((f) => f.fan_id);
  assert.deepEqual([read.includes("90801"), read.includes("90805")], [true, false]);
  await db.run("UPDATE accounts SET send_mode = 'draft' WHERE account_id = ?", [A]);
  await db.run(`DELETE FROM outbox WHERE account_id = ? AND fan_id IN ${only}`, [A]);
  await db.run(`UPDATE fans SET mode = 'human' WHERE account_id = ? AND fan_id IN ${only}`, [A]);
});

test("the automatic welcome and a mass message leave the chat with Jazz, a person's own reply does not", async () => {
  let n = 9800;
  const mode = async (fan: number) => (await getFan(A, String(fan)))!.mode;
  const arrives = async (fan: number, minutesAgo: number) => {
    await event("subscriptions.new", `wel${++n}`, { fan: { id: fan, username: `u${fan}`, name: "New" } });
    if (minutesAgo) await db.run("UPDATE fans SET subscribed_at = ? WHERE account_id = ? AND fan_id = ?", [Date.now() - minutesAgo * 60_000, A, String(fan)]);
  };
  const typed = (fan: number, text: string) => event("messages.sent", `wel${++n}`, { message: { id: n, text, user: { id: fan } } });
  const welcome = "hey thanks for joining my page";
  await arrives(951, 0);
  await typed(951, welcome);
  assert.equal(await mode(951), "assistant"); // seconds after he subscribed
  await arrives(952, 5);
  await typed(952, welcome);
  assert.equal(await mode(952), "human"); // later, and only one other fan got this text
  await arrives(953, 5);
  await typed(953, welcome);
  assert.equal(await mode(953), "assistant"); // the third with the same text
  await typed(953, "I saw you like cars");
  assert.equal(await mode(953), "human"); // a text of his own
  await arrives(954, 0);
  await event("messages.received", `wel${++n}`, { from_user_id: 954, conversation_id: "c", message: { id: n, text: "hi", created_at: new Date().toISOString(), user: { id: 954, username: "u954", name: "New" } } });
  await typed(954, welcome);
  assert.equal(await mode(954), "human"); // he wrote and got an answer, whatever the text

  // the repair of older chats: only those with nothing but such messages
  await db.run("DELETE FROM reply_jobs WHERE account_id = ?", [A]);
  await db.run("UPDATE accounts SET send_mode = 'draft', ai_enabled = 1 WHERE account_id = ?", [A]);
  await event("messages.received", `wel${++n}`, { from_user_id: 952, conversation_id: "c", message: { id: n, text: "hello?", created_at: new Date().toISOString(), user: { id: 952, username: "u952", name: "New" } } });
  await db.run("DELETE FROM reply_jobs WHERE account_id = ?", [A]);
  await db.run(readFileSync("migrations/068_welcome_is_no_person.sql", "utf8"));
  assert.deepEqual([await mode(952), await mode(953)], ["assistant", "human"]);
  assert.ok(await db.one("SELECT 1 AS x FROM reply_jobs WHERE account_id = ? AND fan_id = '952'", [A])); // he is waiting: his draft comes now
  await db.run("DELETE FROM reply_jobs WHERE account_id = ?", [A]);
  await db.run("UPDATE fans SET mode = 'human' WHERE account_id = ? AND fan_id IN ('951','952','953','954')", [A]);
});

test("a message of the last 3 days gets a reply when Jazz comes on; after 12 hours it waits for a person, also on auto", async () => {
  const H = 3_600_000;
  for (const [fan, hours] of [["90961", 80], ["90962", 30], ["90963", 2]] as const) {
    await db.run("INSERT INTO fans (account_id, fan_id, username, name, has_chat, last_message_at, ai_mode) VALUES (?, ?, ?, 'Late', true, ?, 'auto')", [A, fan, `u${fan}`, Date.now() - hours * H]);
    await db.run("INSERT INTO messages (account_id, fan_id, direction, source, text, created_at) VALUES (?, ?, 'in', 'fan', 'how was your day', ?)", [A, fan, Date.now() - hours * H]);
    await store.scheduleReply(A, fan, 0);
  }
  await db.run("UPDATE accounts SET ai_enabled = 1 WHERE account_id = ?", [A]);
  reply = "mm it was good babe, yours?";
  keepPrompt = true;
  try {
    await runWorkerTick();
  } finally {
    reply = "";
    keepPrompt = false;
  }
  assert.equal(prompt.split("nobody answered him").length - 1, 1); // only the one of 30 hours is told so
  prompt = "";
  const got = await db.all<{ fan_id: string; status: string; error: string | null }>("SELECT fan_id, status, error FROM outbox WHERE account_id = ? AND fan_id IN ('90961','90962','90963') ORDER BY fan_id", [A]);
  assert.deepEqual(got, [{ fan_id: "90962", status: "draft", error: "He wrote 30 hours ago. Read it before you send it." }, { fan_id: "90963", status: "queued", error: null }]);
  await db.run("DELETE FROM outbox WHERE account_id = ? AND fan_id IN ('90961','90962','90963')", [A]);
  await db.run("UPDATE fans SET mode = 'human' WHERE account_id = ? AND fan_id IN ('90961','90962','90963')", [A]);
});

test("a fan asks for a set she sells: it is attached, locked at its price; one he already paid for waits for a person", async () => {
  await creator.createItem(A, "product", true, { name: "Stories set", price: 9.99, description: "", tags: [], progression: 1, bundle: false, media: [{ id: "501", type: "photo" }, { id: "502", type: "video" }] });
  let n = 9300;
  const asks = async (fan: number, text: string) => {
    await event("messages.received", `st${++n}`, { from_user_id: fan, conversation_id: "c", message: { id: n, text, created_at: new Date().toISOString(), user: { id: fan, username: `u${fan}`, name: "Lalo" } } });
    await db.run("UPDATE fans SET ai_mode = 'auto' WHERE account_id = ? AND fan_id = ?", [A, String(fan)]);
    await db.run("UPDATE reply_jobs SET run_at = 0 WHERE account_id = ?", [A]);
    await runWorkerTick();
    return db.one<{ status: string; price: number | null; media: string[] | null; error: string | null }>("SELECT status, price, media, error FROM outbox WHERE account_id = ? AND fan_id = ? ORDER BY created_at DESC LIMIT 1", [A, String(fan)]);
  };
  try {
    reply = "here you go babe, all yours";
    assert.deepEqual(await asks(905, "can you send me your story set"), { status: "queued", price: 9.99, media: ["501", "502"], error: null });
    await db.run("UPDATE outbox SET next_attempt_at = 0 WHERE account_id = ? AND fan_id = '905'", [A]);
    await runWorkerTick();
    assert.equal((await asks(905, "send me your stories set"))!.status, "queued"); // the same words with a set
    await db.run("UPDATE outbox SET next_attempt_at = 0 WHERE account_id = ? AND fan_id = '905'", [A]);
    await runWorkerTick();
    assert.equal((await db.one<{ n: number }>("SELECT COUNT(*) AS n FROM outbox WHERE account_id = ? AND fan_id = '905' AND status = 'sent'", [A]))!.n, 2); // both went out, no draft left behind
    reply = "mm nice, tell me about your day";
    assert.deepEqual(await asks(906, "hi there"), { status: "queued", price: null, media: null, error: null });
    await db.run("INSERT INTO messages (account_id, fan_id, direction, source, text, created_at, price, opened, media) VALUES (?, '907', 'out', 'human', 'my set', 1, 9.99, TRUE, '[{\"id\":\"502\"}]')", [A]);
    reply = "here you go again";
    const again = await asks(907, "send me the stories set");
    assert.equal(again!.status, "draft");
    assert.match(again!.error!, /already paid for something in "Stories set"/);
  } finally {
    reply = "";
  }
});

test("a fan asks what else she has: the model is told to offer a set at its price, not to send him to her page", async () => {
  await event("messages.received", "sell1", { from_user_id: 909, conversation_id: "c", message: { id: 9490, text: "Does your payed profile have more xxx content?", created_at: new Date().toISOString(), user: { id: 909, username: "u909", name: "Lalo" } } });
  await db.run("UPDATE reply_jobs SET run_at = 0 WHERE account_id = ?", [A]);
  reply = "mm my Stories set is the one you want, $9.99, want it?";
  keepPrompt = true;
  try {
    await runWorkerTick();
  } finally {
    reply = "";
    keepPrompt = false;
  }
  assert.match(prompt, /this is the moment to sell[^]*Stories set: \$9\.99[^]*Never send him to her page/);
  assert.deepEqual(await db.one("SELECT status, error, price FROM outbox WHERE account_id = ? AND fan_id = '909'", [A]), { status: "draft", error: null, price: null });
});

test("a set she says she sends always goes with the text, and 'where is it?' after an empty promise gets it", async () => {
  let n = 9700;
  const out = () => db.all<{ text: string; status: string; error: string | null; price: number | null }>("SELECT text, status, error, price FROM outbox WHERE account_id = ? AND fan_id = '9097' ORDER BY created_at, id", [A]);
  const says = async (text: string) => {
    await event("messages.received", `owed${n}`, { from_user_id: 9097, conversation_id: "c", message: { id: n++, text, created_at: new Date().toISOString(), user: { id: 9097, username: "u9097", name: "Rob" } } });
    await db.run("UPDATE reply_jobs SET run_at = 0 WHERE account_id = ?", [A]);
    await runWorkerTick();
    const last = (await out()).at(-1)!;
    await db.run("DELETE FROM outbox WHERE account_id = ? AND fan_id = '9097'", [A]);
    return last;
  };
  const she = (text: string, price: number | null = null, media: object[] = []) => db.run("INSERT INTO messages (account_id, fan_id, direction, source, text, price, media, created_at) VALUES (?, '9097', 'out', 'assistant', ?, ?, ?::jsonb, ?)", [A, text, price, JSON.stringify(media), Date.now()]);
  try {
    reply = "right by the ocean babe, so pretty";
    await she("i found the cutest little beach today");
    assert.equal((await says("where is it?")).text, "right by the ocean babe, so pretty"); // nothing was sent or promised: she answers
    assert.equal((await getFan(A, "9097"))!.mode, "assistant");
    reply = "okay babe, here\u2019s the Stories set for $9.99. ready to see more of me?";
    assert.equal((await says("that is so hot")).price, 9.99); // her own words promise it
    reply = "here it is babe, enjoy";
    sendSet = 1;
    assert.equal((await says("you are so hot")).price, 9.99); // no name in the text: the set the writer chose goes with it
    sendSet = 0;
    reply = "okay babe, here's the Stories set for $5";
    const wrong = await says("mm tell me");
    assert.deepEqual([wrong.price, wrong.status], [null, "draft"]);
    assert.match(wrong.error!, /Check it|price/);
    reply = "";
    await she("okay babe, here\u2019s the Stories set for $9.99. ready to see more of me?");
    const owed = await says("where is it?");
    assert.deepEqual([owed.price, owed.text.includes("Stories set")], [9.99, true]);
    assert.equal((await getFan(A, "9097"))!.mode, "assistant");
    await she("here it is, my Stories set", 9.99, [{ id: "501", type: "photo" }]);
    reply = "it's right above babe, just unlock it";
    assert.deepEqual([(await says("where is it?")).text, (await getFan(A, "9097"))!.mode], ["it's right above babe, just unlock it", "assistant"]); // it waits unpaid: she says so
    await event("messages.received", "owedlast", { from_user_id: 9097, conversation_id: "c", message: { id: 9799, text: "i cant open it", created_at: new Date().toISOString(), user: { id: 9097, username: "u9097", name: "Rob" } } });
    await db.run("UPDATE reply_jobs SET run_at = 0 WHERE account_id = ?", [A]);
    await runWorkerTick();
    assert.equal((await getFan(A, "9097"))!.mode, "human"); // it did go out: a person looks
  } finally {
    reply = "";
  }
});

test("one draft waits per chat: a newer one takes its place, only a set he asked for is kept", async () => {
  let n = 9500;
  const says = async (text: string) => {
    await event("messages.received", `one${++n}`, { from_user_id: 908, conversation_id: "c", message: { id: n, text, created_at: new Date().toISOString(), user: { id: 908, username: "u908", name: "Lalo" } } });
    await db.run("UPDATE reply_jobs SET run_at = 0 WHERE account_id = ?", [A]);
    await runWorkerTick();
    return (await db.all<{ text: string }>("SELECT text FROM outbox WHERE account_id = ? AND fan_id = '908' AND status = 'draft' ORDER BY created_at", [A])).map((o) => o.text);
  };
  try {
    reply = "first answer babe";
    assert.deepEqual(await says("hi there"), ["first answer babe"]);
    reply = "second answer babe";
    assert.deepEqual(await says("what are you doing"), ["second answer babe"]);
    reply = "here is the set babe";
    assert.deepEqual(await says("can you send me your story set"), ["here is the set babe"]);
    reply = "still here babe";
    assert.deepEqual(await says("are you there"), ["here is the set babe", "still here babe"]);
  } finally {
    reply = "";
  }
});

test("auto-send chosen for a chat is still chosen after a person had it, unless whoever hands it back may not start it", async () => {
  const queries = await import("../../../src/features/inbox/queries.ts");
  const member = (await users.insertUser("mate@example.com", "x")).id;
  await db.run("INSERT INTO team_members (user_id, owner_id, status, created_at, role) VALUES (?, ?, 'active', 1, 'Chatter')", [member, user.id]);
  const fan = async () => (await getFan(A, "905"))!;
  for (const [who, mode] of [[user.id, "auto"], [member, "draft"]] as const) {
    await db.run("UPDATE fans SET ai_mode = 'auto', mode = 'assistant' WHERE account_id = ? AND fan_id = '905'", [A]);
    await queries.setFanMode(A, "905", "human", "too many AI replies in the last hour");
    assert.equal(await jazzIsWriting((await accounts.getAccount(A))!, await fan()), false); // with a person: Jazz writes nothing
    await inbox.handBack(who, await fan());
    assert.deepEqual([(await fan()).mode, (await fan()).ai_mode], ["assistant", mode]);
  }
});

test("the AI service is busy: the reply is tried again in a minute, and a person gets the chat only after 10 minutes", async () => {
  const state = () => db.one<{ mode: string; jobs: number }>("SELECT mode, (SELECT COUNT(*) FROM reply_jobs j WHERE j.account_id = f.account_id AND j.fan_id = f.fan_id) AS jobs FROM fans f WHERE account_id = ? AND fan_id = '908'", [A]);
  busy = true;
  try {
    await event("messages.received", "busy1", { from_user_id: 908, conversation_id: "c", message: { id: 9400, text: "hello you", created_at: new Date().toISOString(), user: { id: 908, username: "u908", name: "Lalo" } } });
    await db.run("UPDATE reply_jobs SET run_at = 0 WHERE account_id = ? AND fan_id = '908'", [A]);
    await runWorkerTick();
    assert.deepEqual(await state(), { mode: "assistant", jobs: 1 });
    await db.run("UPDATE messages SET created_at = ? WHERE account_id = ? AND fan_id = '908'", [Date.now() - 11 * 60_000, A]);
    await db.run("UPDATE reply_jobs SET run_at = 0 WHERE account_id = ? AND fan_id = '908'", [A]);
    await runWorkerTick();
    assert.deepEqual(await state(), { mode: "human", jobs: 0 });
  } finally {
    busy = false;
  }
});

test("the reasons for a hand-off come from a fixed list, and ordinary talk is not a restricted topic", async () => {
  const { handoffLabel, notArrived, restrictedTopic } = await import("../../../src/features/assistant/schema.ts");
  assert.equal(handoffLabel("Fan sent multiple messages in quick succession, likely spamming."), "Spam");
  assert.equal(handoffLabel("wants a custom video"), "Custom request");
  assert.equal(handoffLabel(""), "Needs a person");
  for (const yes of ["havent got it", "its like text", "i didn\u2019t get the video", "cant open it", "where is my set?"]) assert.equal(notArrived(yes), true, yes);
  for (const no of ["can you send me your stories set", "i never got married", "where are you from?", "it's like magic", "can you see it"]) assert.equal(notArrived(no), false, no);
  assert.equal(handoffLabel("AI could not answer (invalid JSON from Venice)"), "AI could not answer (invalid JSON from Venice)");
  for (const ok of ["nice to meet you", "i'm 10 minutes away from work", "are you this hot in real life", "i am 35", "i want to meet your dog", "just a minor thing"]) assert.equal(restrictedTopic(ok), null, ok);
  assert.equal(restrictedTopic("wanna meet you so bad")?.topic, "Meeting in real life");
  assert.equal(restrictedTopic("i\u2019m 16 years old")?.topic, "Minors");
  assert.equal(restrictedTopic("can i pay you on paypal")?.topic, "Paying outside OnlyFans");
});

test("a service ticked in the Bio gets one warm line and a person; one not ticked gets a kind no; a price question never gets a stock line", async () => {
  await db.run("UPDATE creator_bio SET bio = jsonb_set(bio::jsonb, '{services}', '[\"Dick rating\"]') WHERE account_id = ?", [A]);
  let n = 9600;
  const asks = async (fan: number, text: string, mode: "draft" | "auto") => {
    await event("messages.received", `sv${++n}`, { from_user_id: fan, conversation_id: "c", message: { id: n, text, created_at: new Date().toISOString(), user: { id: fan, username: `u${fan}`, name: "Lalo" } } });
    await db.run("UPDATE fans SET ai_mode = ? WHERE account_id = ? AND fan_id = ?", [mode, A, String(fan)]);
    await db.run("UPDATE reply_jobs SET run_at = 0 WHERE account_id = ?", [A]);
    await runWorkerTick();
    const f = (await getFan(A, String(fan)))!;
    return { mode: f.mode, why: f.handoff_reason, out: await db.all<{ text: string; status: string }>("SELECT text, status FROM outbox WHERE account_id = ? AND fan_id = ? ORDER BY created_at", [A, String(fan)]) };
  };
  const due = async (fan: number) => { await db.run("UPDATE outbox SET next_attempt_at = 0 WHERE account_id = ? AND fan_id = ?", [A, String(fan)]); await runWorkerTick(); };
  const status = async (fan: number) => (await db.one<{ status: string }>("SELECT status FROM outbox WHERE account_id = ? AND fan_id = ? ORDER BY created_at DESC LIMIT 1", [A, String(fan)]))!.status;
  const drafted = await asks(9001, "can you rate my dick", "draft");
  assert.deepEqual([drafted.mode, drafted.why, drafted.out.length, drafted.out[0]!.status], ["human", "Asked for a service: Dick rating", 1, "draft"]);
  assert.match(drafted.out[0]!.text, /get back to you/);

  assert.equal((await asks(9002, "can you rate my dick", "auto")).out[0]!.status, "queued");
  await due(9002);
  assert.equal(await status(9002), "sent"); // the one line that may follow the hand-off
  await asks(9003, "can you rate my dick", "auto");
  await db.run("INSERT INTO messages (account_id, fan_id, direction, source, text, created_at) VALUES (?, '9003', 'out', 'human', 'hey, me here', ?)", [A, Date.now() + 1000]);
  await due(9003);
  assert.equal(await status(9003), "rejected"); // a person was faster
  await db.run("UPDATE outbox SET status = 'queued', approved_by = ? WHERE account_id = ? AND fan_id = '9001'", [user.id, A]);
  await due(9001);
  assert.equal(await status(9001), "sent"); // approved by a person

  try {
    reply = "x";
    handsOff = true;
    const no = await asks(9004, "do you do customs", "draft");
    assert.equal(no.mode, "assistant");
    assert.match(no.out[0]!.text, /don't do that one/);
    const price = await asks(9005, "how much i can pay for it", "draft");
    assert.deepEqual([price.mode, price.why, price.out.length], ["human", "Asked for a price", 0]);
  } finally {
    reply = "";
    handsOff = false;
  }
});

test("switching auto-send on for the whole account also sends every draft that waited, however old: not one with a problem to fix, a bump, or one of a chat that is on Draft or with a person", async () => {
  const add = async (fan: string, o: { error?: string; ageH?: number; campaign?: "tip"; aiMode?: "draft"; mode?: string } = {}) => {
    await db.run("INSERT INTO fans (account_id, fan_id, username, name, has_chat, last_message_at, ai_mode, mode) VALUES (?, ?, ?, 'Al', true, ?, ?, ?)", [A, fan, `u${fan}`, Date.now(), o.aiMode ?? null, o.mode ?? "assistant"]);
    const id = await store.createOutboxItem(A, fan, `soft morning light ${fan}`, "assistant", "draft", o.error ?? null, null, { campaign: o.campaign });
    if (o.ageH) await db.run("UPDATE outbox SET created_at = ? WHERE id = ?", [Date.now() - o.ageH * 3_600_000, id]);
    return id;
  };
  const status = async (id: string) => (await store.getOutboxItem(id))!.status;
  const one = await add("9301");
  const old = [await add("9304", { ageH: 13 }), await add("9308", { ageH: 70, error: "Old chat: he wrote 40 days ago. Read it before you send it." }), await add("9309", { ageH: 20, error: "He wrote 14 hours ago. Read it before you send it." })];
  const stay = [await add("9303", { error: "Mentions a price that is not on the menu." }), await add("9305", { campaign: "tip" }), await add("9306", { aiMode: "draft" }), await add("9307", { mode: "human" })];
  const { flagsHandler } = await import("../../../src/features/creator/handlers.ts");
  const flags = (sendMode: string) => flagsHandler({ user, params: { accountId: A }, json: async () => ({ sendMode }), url: new URL("http://x/") } as never);
  await flags("auto"); // the whole account
  try {
    for (const id of [one, ...old]) assert.equal(await status(id), "queued");
    const at = async (id: string) => (await store.getOutboxItem(id))!.next_attempt_at;
    assert.ok((await at(old[1]!)) > (await at(one)) + 20_000); // newest first, with room between the chats
    const fresh = await store.createOutboxItem(A, "9304", "a new answer", "assistant", "draft", null, null, {});
    await store.dropOlderDrafts(A, "9304", fresh, false);
    assert.equal(await status(old[0]!), "rejected"); // he wrote again: the new reply takes its place
    for (const id of stay) assert.equal(await status(id), "draft");
    await db.run("UPDATE outbox SET next_attempt_at = 0 WHERE id = ?", [one]);
    await runWorkerTick();
    assert.equal(await status(one), "sent"); // through the checks right before a send
    await flags("auto"); // already on: nothing starts
    assert.equal(await status(fresh), "draft");
  } finally {
    await flags("draft");
  }
});

test("fans OnlyFans takes no message for never pause auto-send: Jazz's reply is dropped, a person's stays visible as failed", async () => {
  await db.run("UPDATE outbox SET updated_at = 0 WHERE account_id = ?", [A]); // only what happens here counts
  await accounts.setSendModes(A, "auto", "draft");
  blocked = true;
  try {
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      await db.run("INSERT INTO fans (account_id, fan_id, username, name, has_chat, last_message_at) VALUES (?, ?, 'gone', 'Al', true, ?)", [A, `940${i}`, Date.now()]);
      ids.push(await store.createOutboxItem(A, `940${i}`, `soft morning light ${i}`, i === 4 ? "human" : "assistant", "queued", null, i === 4 ? user.id : null, {}));
    }
    await runWorkerTick();
    const rows = await Promise.all(ids.map((id) => store.getOutboxItem(id)));
    assert.deepEqual(rows.map((r) => r!.status), ["rejected", "rejected", "rejected", "rejected", "failed"]);
    assert.match(rows[0]!.error!, /Cannot send message to this user/);
    assert.equal((await accounts.getAccount(A))!.auto_paused_at, null);
  } finally {
    blocked = false;
    await accounts.setSendModes(A, "draft", "draft");
  }
});
