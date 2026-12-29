import assert from "node:assert/strict";
import { after, test } from "node:test";
import { startFakeOfmapi } from "../../support/fakeofmapi.ts";
import { closeAppPool, startTestDb } from "../../support/pgserver.ts";

const sent: { path: string; body: any }[] = [];
let answer: [number, unknown] = [201, { id: 9001, queueId: 9001 }];
const pg = await startTestDb();
const ofm = await startFakeOfmapi([1], 3, (req, url, json) => {
  if (req.method === "GET") return false;
  let raw = "";
  req.on("data", (c) => (raw += c)).on("end", () => { sent.push({ path: `${req.method} ${url.pathname}`, body: raw ? JSON.parse(raw) : null }); json(...answer); });
  return true;
});
process.env.DATABASE_URL = pg.url;
process.env.DB_POOL_MAX = "1";
process.env.APP_SECRET ||= "ab".repeat(32);
process.env.OFMAPI_BASE_URL = ofm.base;
const { db } = await import("../../../src/lib/db.ts");
const { encrypt } = await import("../../../src/lib/crypto.ts");
const users = await import("../../../src/features/auth/queries.ts");
const accounts = await import("../../../src/features/accounts/queries.ts");
const inbox = await import("../../../src/features/inbox/queries.ts");
const { massSendHandler } = await import("../../../src/features/creator/handlers.ts");
const creator = await import("../../../src/features/creator/service.ts");

after(async () => {
  await closeAppPool();
  await pg.stop();
  await ofm.stop();
});

const user = await users.insertUser("mass@example.com", "x");
await accounts.insertConnection(user.id, { keyEnc: encrypt("ofmapi_test_key_000000000000"), last4: "0000", teamName: null, teamSlug: null, credits: null, webhookToken: "t".repeat(24), webhookSecretEnc: encrypt("s") });
await accounts.insertAccount("acct_a", user.id, "a", "A", "{}");
await accounts.insertAccount("acct_b", user.id, "b", "B", "{}");
for (const id of ["1", "2", "3", "4"]) await inbox.upsertFan("acct_a", id, { username: `fan${id}`, name: `Fan ${id}` });
await inbox.upsertFan("acct_b", "9", { username: "other", name: "Other" });
await db.run("UPDATE fans SET expires_at = ? WHERE fan_id = '4'", [Date.now() - 86_400_000]);
const newList = async (name: string, fans: string[]) => {
  await creator.createItem("acct_a", "fanlist", true, { name, ofId: null, count: 0 });
  const id = (await db.one<{ id: number }>("SELECT MAX(id) AS id FROM creator_items"))!.id;
  await creator.changeListMembers("acct_a", id, fans, "add");
  return id;
};
const vip = await newList("VIPs", ["1", "2"]);
const no = await newList("Never", ["2"]);
const active = { match: "all", rules: [{ field: "expired", op: "=", value: "no" }] };
const make = (over: object = {}) => ({ id: crypto.randomUUID(), text: "new set is up", media: [], tags: [], price: 0, rules: active, lists: [] as number[], exclude: [] as number[], audience: "Test", scheduleAt: null as number | null, ...over });
const post = (body: object) => massSendHandler({ user: { id: user.id }, params: { accountId: "acct_a" }, json: async () => body } as any) as Promise<any>;

test("the audience: active fans of this account only, on a chosen list, never on an excluded one", async () => {
  assert.deepEqual((await creator.massAudience("acct_a", make())).sort(), ["1", "2", "3"]);
  assert.deepEqual(await creator.massAudience("acct_a", make({ lists: [vip], exclude: [no] })), ["1"]);
  assert.deepEqual(await creator.massAudience("acct_a", make({ lists: [no], exclude: [no] })), []);
  await assert.rejects(() => creator.massAudience("acct_a", make({ exclude: [999] })), { status: 409 }); // a deleted list never means "nobody is excluded"
});

test("without the number that was said yes to it only counts, and a grown audience stops it", async () => {
  assert.deepEqual(await post(make()), { count: 3 });
  await assert.rejects(() => post(make({ expected: 2 })), { status: 409 });
  assert.equal(sent.length, 0);
});

test("a paid message goes out once, with the free media as its preview", async () => {
  const m = make({ text: "look", media: [{ id: "500", free: true }, { id: "501" }], price: 9.99, lists: [vip], expected: 2 });
  assert.equal((await post(m)).status, "sent");
  assert.deepEqual(sent, [{ path: "POST /v1/accounts/acct_a/mass-messages", body: { text: "look", recipients: [1, 2], media: [500, 501], price: 9.99, previewMediaIds: [500] } }]);
  await assert.rejects(() => post(m), { status: 409 });
  await assert.rejects(() => post({ ...m, id: crypto.randomUUID() }), { status: 409 }); // the same words again within 10 minutes
  assert.equal(sent.length, 1);
});

test("a single fan gets it as a message of his own: the provider's mass call needs two", async () => {
  await post(make({ text: "just you", lists: [vip], exclude: [no], media: [{ id: "501" }], price: 5, expected: 1 }));
  assert.deepEqual(sent.pop(), { path: "POST /v1/accounts/acct_a/conversations/1/messages", body: { text: "just you", media: [501], price: 5 } });
  await assert.rejects(() => post(make({ text: "mixed", lists: [vip], exclude: [no], media: [{ id: "500", free: true }, { id: "501" }], price: 5, expected: 1 })), { status: 400 });
});

test("wrong ones are refused before anything is sent", async () => {
  for (const bad of [{ text: "" }, { text: "hi {name}" }, { price: 5 }, { media: [{ id: "1" }], price: 0 }, { media: [{ id: "1" }], price: 201 }]) await assert.rejects(() => post(make({ ...bad, expected: 3 })), { status: 400 });
  await assert.rejects(() => post(make({ scheduleAt: Date.now() - 1000, expected: 3 })), { status: 400 });
  assert.equal(sent.length, 1);
});

test("a refusal can be tried again, a lost answer cannot", async () => {
  answer = [422, { detail: "bad media" }];
  assert.equal((await post(make({ text: "second", expected: 3 }))).status, "failed");
  answer = [502, { detail: "gateway" }];
  assert.equal((await post(make({ text: "second", expected: 3 }))).status, "unknown");
  await assert.rejects(() => post(make({ text: "second", expected: 3 })), { status: 409 });
});

test("a scheduled one can be cancelled until it goes out, and only when OnlyFans says yes", async () => {
  answer = [201, { id: 77, queueId: 77 }];
  const m = make({ text: "later", scheduleAt: Date.now() + 3_600_000, expected: 3 });
  assert.equal((await post(m)).status, "scheduled");
  assert.equal(sent.at(-1)!.body.scheduleAt, new Date(m.scheduleAt!).toISOString());
  answer = [200, { success: false }];
  await assert.rejects(() => creator.cancelMass(user.id, "acct_a", m.id), { status: 502 });
  answer = [200, { success: true }];
  await assert.rejects(() => creator.cancelMass(user.id, "acct_b", m.id), { status: 404 });
  await creator.cancelMass(user.id, "acct_a", m.id);
  assert.equal(sent.at(-1)!.path, "DELETE /v1/accounts/acct_a/messages-queue/77");
  assert.equal((await creator.massSends("acct_a")).find((s) => s.id === m.id)!.status, "cancelled");
});

test("our own mass message is not taken for a person's reply, not even to a fan who waits for an answer", async () => {
  await inbox.addMessage("acct_a", "1", "in", "fan", "hey", { ofId: "m1" });
  assert.equal(await inbox.isAutomaticMessage("acct_a", "1", "look"), true);
  assert.equal(await inbox.isAutomaticMessage("acct_a", "1", "a real reply"), false);
  assert.equal(await inbox.isAutomaticMessage("acct_a", "1", "later"), false); // cancelled: it never went out
});
