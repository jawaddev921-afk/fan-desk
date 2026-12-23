import assert from "node:assert/strict";
import http from "node:http";
import { after, test } from "node:test";
import { closeAppPool, startTestDb } from "../../support/pgserver.ts";

// A stand-in for Venice that answers the "read this chat for facts" call with a fixed JSON and keeps the last request.
let reply = JSON.stringify({ preferences: ["voice notes", " feet "], notes: [{ label: "Pets", text: "a dog called Moose" }, { label: "Job", text: "" }] });
let seen = "";
const venice = http.createServer(async (req, res) => {
  let raw = "";
  for await (const c of req) raw += c;
  seen = raw;
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ choices: [{ message: { content: reply } }], usage: { prompt_tokens: 500, completion_tokens: 40 } }));
});
// A stand-in for the local Ollama (development): same job, no key.
let ollamaSeen = "";
const ollama = http.createServer(async (req, res) => {
  let raw = "";
  for await (const c of req) raw += c;
  ollamaSeen = raw;
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ message: { content: JSON.stringify({ preferences: ["roleplay"], notes: [{ label: "City", text: "lives in Leeds" }] }) }, prompt_eval_count: 300, eval_count: 30 }));
});
await new Promise<void>((r) => venice.listen(0, "127.0.0.1", r));
await new Promise<void>((r) => ollama.listen(0, "127.0.0.1", r));
const pg = await startTestDb();
process.env.DATABASE_URL = pg.url;
process.env.DB_POOL_MAX = "1";
process.env.APP_SECRET ||= "ab".repeat(32);
process.env.AI_PROVIDER = "none";
process.env.VENICE_BASE_URL = `http://127.0.0.1:${(venice.address() as { port: number }).port}/api/v1`;
const { encrypt } = await import("../../../src/lib/crypto.ts");
const users = await import("../../../src/features/auth/queries.ts");
const accounts = await import("../../../src/features/accounts/queries.ts");
const inbox = await import("../../../src/features/inbox/queries.ts");
const schema = await import("../../../src/features/inbox/schema.ts");
const svc = await import("../../../src/features/accounts/service.ts");
const { fillFacts } = await import("../../../src/features/assistant/service.ts");

after(async () => {
  venice.close();
  ollama.close();
  await closeAppPool();
  await pg.stop();
});

const A = "acct_facts", B = "acct_other";
const user = await users.insertUser("facts@example.com", "x");
await accounts.insertConnection(user.id, { keyEnc: encrypt("ofmapi_test_key_000000000000"), last4: "0000", teamName: null, teamSlug: null, credits: null, webhookToken: "f".repeat(24), webhookSecretEnc: encrypt("s") });
await accounts.insertAccount(A, user.id, "a", "A", "{}");
await inbox.upsertFan(A, "1", {});
await inbox.upsertFan(A, "2", {});
await inbox.upsertFan(B, "1", {});

test("parseFacts keeps clean, short facts and turns anything unexpected into none", () => {
  assert.deepEqual(schema.parseFacts(reply), { preferences: ["voice notes", "feet"], notes: [{ label: "Pets", text: "a dog called Moose" }] }); // the empty note is dropped
  assert.deepEqual(schema.parseFacts("not json"), { preferences: [], notes: [] });
  assert.deepEqual(schema.parseFacts(JSON.stringify({ preferences: "feet", notes: [{ text: 5 }] })), { preferences: [], notes: [] });
  assert.equal(schema.parseFacts(JSON.stringify({ preferences: Array.from({ length: 20 }, (_, i) => `p${i}`), notes: [] })).preferences.length, 10);
});

test("factsBlock is empty with no facts, and otherwise lists the notes and the likes for the writer", () => {
  assert.equal(schema.factsBlock([]), "");
  const t = schema.factsBlock([{ kind: "note", label: "Pets", text: "a dog called Moose" }, { kind: "preference", label: null, text: "voice notes" }]);
  assert.match(t, /Pets: a dog called Moose/);
  assert.match(t, /He likes: voice notes\./);
  assert.match(t, /never invent more about him/);
});

test("a fact is stored once (same text, any case), is scoped to its account and fan, and the number per fan is capped", async () => {
  const f = (text: string) => ({ kind: "note" as const, label: "Job", text, source: "manual" as const });
  assert.equal(await inbox.addFact(A, "1", f("Nurse"), 3), true);
  assert.equal(await inbox.addFact(A, "1", f("nurse"), 3), false); // the same, other case
  assert.equal(await inbox.addFact(A, "1", f("Pilot"), 3), true);
  assert.equal(await inbox.addFact(A, "1", f("Chef"), 3), true);
  assert.equal(await inbox.addFact(A, "1", f("Cook"), 3), false); // the cap
  assert.equal(await inbox.addFact(A, "2", f("Nurse"), 3), true); // another fan
  const mine = await inbox.factsOf(A, "1");
  assert.equal(mine.length, 3);
  await inbox.deleteFact(B, "1", mine[0]!.id); // another account cannot remove it
  assert.equal((await inbox.factsOf(A, "1")).length, 3);
  await inbox.deleteFact(A, "1", mine[0]!.id);
  assert.equal((await inbox.factsOf(A, "1")).length, 2);
});

test("Fill with AI needs the owner's Venice key and enough chat, then stores what the model found (AI-marked) without doubling it", async () => {
  await assert.rejects(fillFacts(A, "2"), /Venice or OpenRouter key/);
  await svc.setAiKey(user.id, "vn_abcdefghijklmnopqrstuvwxyz012345", "venice-uncensored-1-2", async () => {});
  await assert.rejects(fillFacts(A, "2"), /not enough/);
  await inbox.addMessage(A, "2", "in", "fan", "my dog moose loves the beach", { ofId: "m1", createdAt: 1000 });
  await inbox.addMessage(A, "2", "in", "fan", "i love voice notes", { ofId: "m2", createdAt: 2000 });
  assert.deepEqual(await fillFacts(A, "2"), { added: 3 }); // Nurse already there from the test above; these are new
  assert.match(seen, /FAN: my dog moose/);
  const got = await inbox.factsOf(A, "2");
  assert.ok(got.some((x) => x.kind === "note" && x.label === "Pets" && x.source === "ai"));
  assert.deepEqual(await fillFacts(A, "2"), { added: 0 }); // pressing it again adds nothing twice
  reply = "garbage";
  assert.deepEqual(await fillFacts(A, "2"), { added: 0 }); // a bad answer stores nothing and does not crash
});

test("the AI is shown what the fan did with each offer (paid, or passed) next to what he said", async () => {
  reply = JSON.stringify({ preferences: ["boobs set"], notes: [{ label: "Spending", text: "called a $14.99 set too expensive" }] });
  await inbox.upsertFan(A, "3", {});
  await inbox.addMessage(A, "3", "in", "fan", "can you send me your boobs set", { ofId: "p1", createdAt: 1000 });
  await inbox.addMessage(A, "3", "out", "assistant", "Here is my Boobs Set", { ofId: "p2", createdAt: 2000, price: 14.99, opened: false });
  await inbox.addMessage(A, "3", "in", "fan", "this is too expensive", { ofId: "p3", createdAt: 3000 });
  await inbox.addMessage(A, "3", "out", "creator", "my stories set then", { ofId: "p4", createdAt: 4000, price: 9.99, opened: true });
  assert.deepEqual(await fillFacts(A, "3"), { added: 2 });
  assert.match(seen, /Here is my Boobs Set \[offered at \$14\.99, not bought\]/);
  assert.match(seen, /my stories set then \[he paid \$9\.99\]/);
  assert.ok((await inbox.factsOf(A, "3")).some((f) => f.label === "Spending" && f.source === "ai"));
});

test("in development the local Ollama reads the chat when the owner has no Venice key", async () => {
  const dev = await users.insertUser("dev-ollama@example.com", "x");
  await accounts.insertConnection(dev.id, { keyEnc: encrypt("ofmapi_test_key_111111111111"), last4: "1111", teamName: null, teamSlug: null, credits: null, webhookToken: "g".repeat(24), webhookSecretEnc: encrypt("s") });
  await accounts.insertAccount("acct_ollama", dev.id, "o", "O", "{}");
  await inbox.upsertFan("acct_ollama", "9", {});
  await inbox.addMessage("acct_ollama", "9", "in", "fan", "i live in leeds", { ofId: "o1", createdAt: 1000 });
  await inbox.addMessage("acct_ollama", "9", "in", "fan", "i love roleplay", { ofId: "o2", createdAt: 2000 });
  assert.equal(process.env.AI_PROVIDER, "none");
  await assert.rejects(fillFacts("acct_ollama", "9"), /Venice or OpenRouter key/); // production: no key, no read
  process.env.AI_PROVIDER = "ollama";
  process.env.OLLAMA_URL = `http://127.0.0.1:${(ollama.address() as { port: number }).port}`;
  try {
    assert.deepEqual(await fillFacts("acct_ollama", "9"), { added: 1 }); // the City note; a small model's preference tags are not kept
    assert.match(ollamaSeen, /FAN: i live in leeds/);
    assert.ok((await inbox.factsOf("acct_ollama", "9")).some((f) => f.label === "City" && f.source === "ai"));
  } finally {
    process.env.AI_PROVIDER = "none";
  }
});

test("hintsBlock tells the writer what the person asked for, and is empty when nothing was chosen", async () => {
  const { hintsBlock } = await import("../../../src/features/assistant/service.ts");
  assert.equal(hintsBlock({ tones: [], explicitness: null, length: null }), "");
  const t = hintsBlock({ tones: ["Spicy", "Casual"], explicitness: "implicit", length: "short" });
  assert.match(t, /more spicy, casual/);
  assert.match(t, /implicit/);
  assert.match(t, /short \(short = one sentence/);
  assert.match(t, /red lines still hold/);
});

test("parseFacts drops the filler a small model writes for a category the fan never mentioned", () => {
  const r = schema.parseFacts(JSON.stringify({ preferences: ["lingerie", "None mentioned", "unknown", "-"], notes: [{ label: "Job", text: "None mentioned" }, { label: "City", text: "Not mentioned" }, { label: "Pets", text: "No data" }, { label: "Prices", text: "Complains about prices" }, { label: "Family", text: "Nothing else" }] }));
  assert.deepEqual(r.preferences, ["lingerie"]);
  assert.deepEqual(r.notes, [{ label: "Prices", text: "Complains about prices" }]);
});

test("quickNotes: the fan's own sentence for each topic, newest first, nothing guessed, and a promotion is not a fact", () => {
  const texts = ["ok sounds good", "I work nights as a nurse. what are you up to", "I live in Leeds so it is late here", "I can't afford much this month sorry", "hey"];
  const notes = schema.quickNotes(texts);
  assert.deepEqual(notes.map((n) => n.label), ["Job", "Location", "Budget"]);
  assert.equal(notes[0]!.text, "I work nights as a nurse.");
  assert.equal(notes[1]!.text, "I live in Leeds so it is late here");
  assert.deepEqual(schema.quickNotes(["hi", "nice", "wow"]), []); // no topic: no notes
  const promo = ["everything you've been craving is here in this bundle, unlock this while you can!", "btw i'm going LIVE tomorrow at 1pm EST, come hang out", "YOUR CYBER MONDAY GOLD TICKET: 10 videos for $10"];
  assert.deepEqual(schema.quickNotes(promo), []); // a creator selling to him says nothing about him
});

test("groundedFacts keeps only what the fan's own words back up", () => {
  const fan = ["I work nights as a nurse, love my dog Max", "too tired today lol"];
  const r = schema.groundedFacts({ preferences: ["romance", "nurse"], notes: [{ label: "Job", text: "works nights as a nurse" }, { label: "Prices", text: "complains about prices" }, { label: "Pets", text: "Lexi the cat" }, { label: "Family", text: "her sister Serena" }, { label: "hold", text: "hold please" }] }, ["I work nights as a nurse, hold please"]);
  assert.deepEqual(r.preferences, []); // a small model's "likes" are not trusted at all
  assert.ok(!r.notes.some((n) => n.label === "hold")); // a label the prompt did not ask for is dropped even when its words are in the chat
  assert.deepEqual(r.notes.map((n) => n.label), ["Job"]);
  const named = schema.groundedFacts({ preferences: [], notes: [{ label: "Pets", text: "Lexi" }, { label: "Job", text: "nurse" }] }, ["I am a nurse and Lexi is my favourite"], ["Lexi Solace"]);
  assert.deepEqual(named.notes.map((n) => n.label), ["Job"]); // his calling her "Lexi" does not make "Lexi" a pet
});

test("selfSentences keeps what the fan says about himself and drops what he says about her", () => {
  const fan = ["Hey welcome back Lexi! I loved the OFTV of you and Serena shopping for each other. The New Buffalo trip was good, too.", "And yes, you're doing it on IG, too! You pimp, you.", "I work nights as a nurse. what are you up to", "my wife does not know lol", "nice pics"];
  assert.deepEqual(schema.selfSentences(fan, ["Lexi Solace"]), ["I work nights as a nurse.", "my wife does not know lol"]);
});

test("quickPreferences: the topics the fan asks for, even as a question, and not a promotion's", () => {
  const fan = ["new b/g or threesome content?", "that sounds sexy af, do you do custom videos?", "ok", "I love feet pics"];
  assert.deepEqual(schema.quickPreferences(fan), ["Threesome", "Boy/girl (b/g)", "Feet", "Custom video"]);
  assert.deepEqual(schema.quickPreferences(["YOUR CYBER MONDAY threesome bundle, unlock it for $10", "hello"]), []); // a promotion in his inbox
  assert.deepEqual(schema.quickPreferences(["hi", "how are you"]), []);
});

test("groundedFacts: a fact is not backed by the function words it shares with the chat", () => {
  const fan = ["did I do something to get ignored? I have purchased content in the past"];
  const r = schema.groundedFacts({ preferences: [], notes: [{ label: "Pets", text: "I have a dog" }, { label: "Job", text: "has purchased content in the past" }] }, fan);
  assert.deepEqual(r.notes.map((n) => n.label), ["Job"]); // "I have a dog": "dog" is not in what he said, "have" and "I" say nothing
});
