import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeAppPool, startTestDb } from "../../support/pgserver.ts";

const pg = await startTestDb();
process.env.DATABASE_URL = pg.url;
process.env.DB_POOL_MAX = "1";
process.env.APP_SECRET ||= "ab".repeat(32);
const { db } = await import("../../../src/lib/db.ts");
const svc = await import("../../../src/features/accounts/service.ts");

after(async () => {
  await closeAppPool();
  await pg.stop();
});

const KEY = "vn_abcdefghijklmnopqrstuvwxyz0123456789";
const ok = async () => {};
let userA = 0, userB = 0;

test("setup: two users", async () => {
  await db.run("INSERT INTO users (email, pw_hash, name, created_at) VALUES ('a@k.test','x','A',1), ('b@k.test','x','B',1)");
  userA = (await db.one<{ id: number }>("SELECT id FROM users WHERE email = 'a@k.test'"))!.id;
  userB = (await db.one<{ id: number }>("SELECT id FROM users WHERE email = 'b@k.test'"))!.id;
});

test("a Venice key is checked, stored encrypted with its model, and only its last 4 characters and the model can be read back", async () => {
  assert.equal(await svc.aiKeyInfo(userA), null);
  const r = await svc.setAiKey(userA, `  ${KEY}  `, "venice-uncensored-role-play", ok);
  assert.equal(r.last4, KEY.slice(-4));
  const row = await db.one<{ key_enc: string }>("SELECT key_enc FROM ai_keys WHERE user_id = ?", [userA]);
  assert.ok(row && !row.key_enc.includes(KEY)); // not stored in the clear
  assert.deepEqual(await svc.aiKeyInfo(userA), { last4: KEY.slice(-4), model: "venice-uncensored-role-play" });
});

test("the default model is the cheap one; an unknown model, a junk key or a key Venice rejects is never stored", async () => {
  await svc.setAiKey(userB, KEY, undefined, ok);
  assert.equal((await svc.aiKeyInfo(userB))?.model, "venice-uncensored-1-2");
  await svc.removeAiKey(userB);
  await assert.rejects(svc.setAiKey(userB, KEY, "some-other-model", ok), /listed models/);
  await assert.rejects(svc.setAiKey(userB, "short", undefined, ok), /does not look like a Venice/);
  await assert.rejects(svc.setAiKey(userB, KEY, undefined, async () => { throw new Error("401"); }), /401/);
  assert.equal(await svc.aiKeyInfo(userB), null);
  assert.equal(await svc.aiClientFor(userB), null);
});

test("the assistant gets a ready client for the owner's key and nothing for a user without one; removing the key stops it", async () => {
  const c = (await svc.aiClientFor(userA)) as { kind?: string; model?: string } | null; // a client, never the key itself
  assert.deepEqual([c?.kind, c?.model], ["venice", "venice-uncensored-role-play"]);
  assert.equal(await svc.aiClientFor(userB), null); // one user's key is never used for another
  await svc.removeAiKey(userA);
  assert.equal(await svc.aiClientFor(userA), null);
  assert.equal(await svc.aiKeyInfo(userA), null);
});

test("an OpenRouter key goes with an OpenRouter model, never with a Venice one, and gets its own client", async () => {
  const OR = "sk-or-v1-abcdefghijklmnopqrstuvwxyz";
  await assert.rejects(svc.setAiKey(userA, OR, "venice-uncensored-1-2", ok), /pick one of the OpenRouter models/);
  await assert.rejects(svc.setAiKey(userA, KEY, "thedrummer/cydonia-24b-v4.1", ok), /pick one of the Venice models/);
  await svc.setAiKey(userA, OR, undefined, ok);
  const c = await svc.aiClientFor(userA);
  assert.deepEqual([c?.label, c?.model], ["openrouter", "cognitivecomputations/dolphin-mistral-24b-venice-edition"]);
  await svc.setAiKey(userA, "gsk_abcdefghijklmnopqrstuvwxyz", undefined, ok); // a Groq key: its model without our "groq:", and little to read
  const g = await svc.aiClientFor(userA);
  assert.deepEqual([g?.label, g?.model, g?.small], ["groq", "qwen/qwen3.8-27b", true]);
  await svc.removeAiKey(userA);
});

test("replacing a key keeps one row per user", async () => {
  await svc.setAiKey(userA, KEY, undefined, ok);
  await svc.setAiKey(userA, KEY.replace(/.{4}$/, "WXYZ"), undefined, ok);
  assert.equal((await db.one<{ n: number }>("SELECT COUNT(*)::int AS n FROM ai_keys WHERE user_id = ?", [userA]))!.n, 1);
  assert.equal((await svc.aiKeyInfo(userA))?.last4, "WXYZ");
});
