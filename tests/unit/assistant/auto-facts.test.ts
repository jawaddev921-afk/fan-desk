import assert from "node:assert/strict";
import http from "node:http";
import { after, test } from "node:test";
import { closeAppPool, startTestDb } from "../../support/pgserver.ts";

// Notes are found by themselves: the free rules on every chat the fan wrote in, the AI (the owner's Venice key) only on active chats of accounts with Jazz on.
let aiCalls = 0;
const venice = http.createServer(async (req, res) => {
  for await (const _ of req) void _;
  aiCalls++;
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ preferences: ["roleplay"], notes: [{ label: "Pets", text: "a dog called Moose" }] }) } }], usage: { prompt_tokens: 100, completion_tokens: 10 } }));
});
await new Promise<void>((r) => venice.listen(0, "127.0.0.1", r));
const pg = await startTestDb();
process.env.DATABASE_URL = pg.url;
process.env.DB_POOL_MAX = "1";
process.env.APP_SECRET ||= "ab".repeat(32);
process.env.AI_PROVIDER = "none";
process.env.VENICE_BASE_URL = `http://127.0.0.1:${(venice.address() as { port: number }).port}/api/v1`;
const { db } = await import("../../../src/lib/db.ts");
const { encrypt } = await import("../../../src/lib/crypto.ts");
const users = await import("../../../src/features/auth/queries.ts");
const accounts = await import("../../../src/features/accounts/queries.ts");
const inbox = await import("../../../src/features/inbox/queries.ts");
const svc = await import("../../../src/features/accounts/service.ts");
const { runAutoFacts } = await import("../../../src/features/assistant/service.ts");

after(async () => {
  venice.close();
  await closeAppPool();
  await pg.stop();
});

const DAY = 24 * 60 * 60 * 1000;
const user = await users.insertUser("auto-facts@example.com", "x");
await accounts.insertConnection(user.id, { keyEnc: encrypt("ofmapi_test_key_000000000000"), last4: "0000", teamName: null, teamSlug: null, credits: null, webhookToken: "a".repeat(24), webhookSecretEnc: encrypt("s") });
await svc.setAiKey(user.id, "vn_abcdefghijklmnopqrstuvwxyz012345", "venice-uncensored-1-2", async () => {});
const ON = "acct_jazz_on", OFF = "acct_jazz_off";
await accounts.insertAccount(ON, user.id, "on", "On", "{}");
await accounts.insertAccount(OFF, user.id, "off", "Off", "{}");
await accounts.setAiEnabled(ON, true);

let n = 0;
async function chat(acct: string, fan: string, at: number, fanSays: string[]) {
  await inbox.upsertFan(acct, fan, {});
  for (let i = 0; i < 3; i++) await inbox.addMessage(acct, fan, "out", "creator", `hey ${i}`, { ofId: `o${++n}`, createdAt: at - 1000 + i }); // she answered: a real chat, not a promotion
  for (const t of fanSays) await inbox.addMessage(acct, fan, "in", "fan", t, { ofId: `i${++n}`, createdAt: at });
}
const facts = async (acct: string, fan: string) => (await inbox.factsOf(acct, fan)).map((f) => `${f.kind}:${f.label ?? ""}:${f.text}`).sort();

await chat(ON, "1", Date.now(), ["I work nights as a nurse.", "I love feet pics"]); // active
await chat(ON, "2", Date.now() - 60 * DAY, ["I live in Leeds so it is late here", "ok"]); // quiet for two months
await chat(OFF, "3", Date.now(), ["I work nights as a nurse.", "nice"]); // active, but Jazz is off on this account

test("one run: the rules read every chat the fan wrote in, the AI only the active chat of the account with Jazz on", async () => {
  await runAutoFacts();
  assert.equal(aiCalls, 1);
  assert.deepEqual(await facts(ON, "1"), ["note:Job:I work nights as a nurse.", "note:Pets:a dog called Moose", "preference::Feet", "preference::roleplay"]);
  assert.deepEqual(await facts(ON, "2"), ["note:Location:I live in Leeds so it is late here"]); // rules only: too quiet for the AI
  assert.deepEqual(await facts(OFF, "3"), ["note:Job:I work nights as a nurse."]); // rules only: Jazz is off
});

test("nothing new from the fan: nothing is read again; a new message brings the rules back but not the AI within 12 hours", async () => {
  await runAutoFacts();
  assert.equal(aiCalls, 1);
  await inbox.addMessage(ON, "1", "in", "fan", "my wife does not know lol", { ofId: `i${++n}`, createdAt: Date.now() + 1000 });
  const before = (await db.one<{ facts_at: number }>("SELECT facts_at FROM fans WHERE account_id = ? AND fan_id = '1'", [ON]))!.facts_at;
  await runAutoFacts();
  assert.ok((await db.one<{ facts_at: number }>("SELECT facts_at FROM fans WHERE account_id = ? AND fan_id = '1'", [ON]))!.facts_at > before); // the rules read it again
  assert.equal(aiCalls, 1); // the AI read him a moment ago

  await db.run("UPDATE fans SET ai_facts_at = ? WHERE account_id = ? AND fan_id = '1'", [Date.now() - 13 * 60 * 60 * 1000, ON]); // 13 hours later
  await inbox.addMessage(ON, "1", "in", "fan", "still there?", { ofId: `i${++n}`, createdAt: Date.now() + 2000 });
  await runAutoFacts();
  assert.equal(aiCalls, 2);
  const got = await facts(ON, "1");
  assert.ok(got.some((f) => /wife/.test(f)), "the rules found what he said in the new message");
  assert.deepEqual([got.filter((f) => f.includes("Moose")).length, got.filter((f) => f.includes("roleplay")).length], [1, 1]); // the AI's same facts are not stored twice
});
