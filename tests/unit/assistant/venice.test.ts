import assert from "node:assert/strict";
import http from "node:http";
import { after, test } from "node:test";
import { closeAppPool, startTestDb } from "../../support/pgserver.ts";

// A stand-in for Venice that keeps the last request. The Jazz draft must go there when the owner added a Venice key.
let seen: { auth: string; body: any } | null = null;
let dodge = false; // the stand-in dodges a question about her, until it is asked again with her fact in front of it
let calls = 0;
let jobSpam = false; // the stand-in calls a "write her next text" job spam with an empty reply, until it is reminded the job is hers to write
let claim = "none"; // the Bio field the stand-in says it answers from (the writer's own routing)
let retryStays = false; // it keeps dodging even when asked again with the fact
const venice = http.createServer(async (req, res) => {
  let raw = "";
  for await (const c of req) raw += c;
  seen = { auth: String(req.headers.authorization ?? ""), body: JSON.parse(raw) };
  res.writeHead(200, { "Content-Type": "application/json" });
  calls++;
  const asked = JSON.stringify(seen.body).includes("The fan just asked about HER");
  if (jobSpam && !JSON.stringify(seen.body).includes("This is NOT a fan message to judge")) return res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ intent: "spam", needs_human: false, handoff_reason: "", reply: "", summary: "spam?", bio_field: "none" }) } }], usage: { prompt_tokens: 100, completion_tokens: 10 } }));
  const reply = dodge && (!asked || retryStays) ? "oh you want to know what gets me talking? 😉" : dodge ? "fitness and dirty talk mostly 😈 you?" : "mm you're bold today, tell me more";
  res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ intent: "casual", needs_human: false, handoff_reason: "", reply, summary: "Flirty fan.", bio_field: claim }) } }], usage: { prompt_tokens: 3000, completion_tokens: 40 } }));
});
await new Promise<void>((r) => venice.listen(0, "127.0.0.1", r));
const pg = await startTestDb();
process.env.DATABASE_URL = pg.url;
process.env.DB_POOL_MAX = "1";
process.env.APP_SECRET ||= "ab".repeat(32);
process.env.AI_PROVIDER = "none"; // the server has no model of its own: only the owner's Venice key can answer
process.env.VENICE_BASE_URL = `http://127.0.0.1:${(venice.address() as { port: number }).port}/api/v1`;
const { encrypt } = await import("../../../src/lib/crypto.ts");
const users = await import("../../../src/features/auth/queries.ts");
const accounts = await import("../../../src/features/accounts/queries.ts");
const creator = await import("../../../src/features/creator/service.ts");
const svc = await import("../../../src/features/accounts/service.ts");
const { previewReply } = await import("../../../src/features/assistant/service.ts");

after(async () => {
  venice.close();
  await closeAppPool();
  await pg.stop();
});

const user = await users.insertUser("venice@example.com", "x");
await accounts.insertConnection(user.id, { keyEnc: encrypt("ofmapi_test_key_000000000000"), last4: "0000", teamName: null, teamSlug: null, credits: null, webhookToken: "v".repeat(24), webhookSecretEnc: encrypt("s") });
await accounts.insertAccount("acct_ven", user.id, "ven", "Ven", JSON.stringify({ name: "Ven", persona: "warm", menu: [], rules: [], humanSpendThreshold: 100 }));

test("without any key the draft cannot be written (and says where to add one)", async () => {
  await assert.rejects(previewReply("acct_ven", "hey you"), /Jazz tab/);
});

test("with the owner's Venice key the draft is written by Venice, with the same prompt, and the cost is priced for that model", async () => {
  await svc.setAiKey(user.id, "vn_abcdefghijklmnopqrstuvwxyz012345", "venice-uncensored-1-2", async () => {});
  const r = await previewReply("acct_ven", "hey you, what are you wearing?");
  assert.equal(r.reply, "mm you're bold today, tell me more");
  assert.equal(r.model, "venice:venice-uncensored-1-2");
  assert.equal(seen!.auth, "Bearer vn_abcdefghijklmnopqrstuvwxyz012345");
  assert.equal(seen!.body.model, "venice-uncensored-1-2");
  assert.ok(seen!.body.messages[0].content.includes("Honesty rules")); // the safety rules travel with every provider
  assert.ok(seen!.body.messages.at(-1).content.includes("what are you wearing?"));
});

test("with no key of their own, Try Jazz uses the free demo model when the server has one, and says so in the model name", async () => {
  await svc.removeAiKey(user.id);
  process.env.AI_DEMO_URL = process.env.VENICE_BASE_URL; // the same stand-in server
  process.env.AI_DEMO_KEY = "demo_key_abcdefghijklmnop";
  process.env.AI_DEMO_MODEL = "free-model";
  try {
    const r = await previewReply("acct_ven", "hey you, what are you up to?");
    assert.equal(r.model, "demo:free-model");
    assert.equal(seen!.auth, "Bearer demo_key_abcdefghijklmnop");
    assert.deepEqual(seen!.body.response_format, { type: "json_object" });
  } finally {
    delete process.env.AI_DEMO_URL;
    delete process.env.AI_DEMO_KEY;
    delete process.env.AI_DEMO_MODEL;
  }
  await assert.rejects(previewReply("acct_ven", "hey you"), /Jazz tab/); // demo gone: back to asking for a key
});

test("a question about her that the writer dodges is asked again with her Bio fact, even when nothing else was wrong with the first draft", async () => {
  await svc.setAiKey(user.id, "vn_abcdefghijklmnopqrstuvwxyz012345", "venice-uncensored-1-2", async () => {});
  await creator.updateBio("acct_ven", { love_topics: "Fitness and dirty talk and girlfriend like chatting", niche: "I want to know my fans and I love to flirt, favorite topics are whatever you want" }); // common words in other facts must not make a dodge look like an answer
  dodge = true;
  calls = 0;
  try {
    const r = await previewReply("acct_ven", "What topics do you love talking about and why? What subjects do you know a lot about?");
    assert.match(r.reply, /dirty talk/);
    assert.equal(calls, 2); // the dodge, then the retry with the fact
  } finally {
    dodge = false;
  }
});

test("the writer routes the question itself: a question no pattern recognises is still answered from the Bio line it names", async () => {
  await creator.updateBio("acct_ven", { facts: "Im very laid back and nice. i love camping and hiking. I travel often" });
  dodge = true;
  claim = "facts";
  calls = 0;
  try {
    const q = "Share some unexpected facts about yourself \u{1F92F}"; // no regex knows this wording
    await previewReply("acct_ven", q);
    assert.equal(calls, 2); // the first draft dodged, the named line was put in front of it
    assert.ok(seen!.body.messages[0].content.includes("[facts] "), "the facts carry their key");
    assert.match(JSON.stringify(seen!.body.messages), /laid back/); // the retry carries her actual line
  } finally {
    dodge = false;
    claim = "none";
  }
});

test("when the writer names no Bio line and the question is plain, there is no extra call", async () => {
  calls = 0;
  await previewReply("acct_ven", "hey you, what are you up to?");
  assert.equal(calls, 1);
});

test("if the writer keeps dodging even with the fact in front of it, no canned line is written for her: the first draft stands (a tease, never silence, never an invented fact)", async () => {
  dodge = true;
  retryStays = true;
  claim = "facts";
  try {
    const r = await previewReply("acct_ven", "Share some unexpected facts about yourself \u{1F92F}");
    assert.ok(r.reply.trim().length > 0, "a real text, not silence");
    assert.ok(!/laid back|camping|hiking/i.test(r.reply), "no fact is pasted in for the model");
  } finally {
    dodge = false;
    retryStays = false;
    claim = "none";
  }
});

test("a job for her own next text (thank him for paying) that the writer calls spam is asked again, and comes back as a real text", async () => {
  jobSpam = true;
  calls = 0;
  try {
    const turns = [{ from: "fan" as const, text: "hi" }, { from: "creator" as const, text: "hey babe" }];
    const r = await previewReply("acct_ven", turns, false, 'The fan just paid $10. Thank him warmly in a few words.');
    assert.ok(r.reply.trim().length > 0, "a real text, not silence");
    assert.equal(calls, 2); // the empty answer, then the reminder
  } finally {
    jobSpam = false;
  }
});
