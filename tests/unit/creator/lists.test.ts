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
const inbox = await import("../../../src/features/inbox/queries.ts");
const creator = await import("../../../src/features/creator/service.ts");

after(async () => {
  await closeAppPool();
  await pg.stop();
});

const user = await users.insertUser("lists@example.com", "x");
await accounts.insertConnection(user.id, { keyEnc: encrypt("ofmapi_test_key_000000000000"), last4: "0000", teamName: null, teamSlug: null, credits: null, webhookToken: "t".repeat(24), webhookSecretEnc: encrypt("s") });
await accounts.insertAccount("acct_a", user.id, "a", "A", "{}");
await accounts.insertAccount("acct_b", user.id, "b", "B", "{}");
for (const id of [1, 2, 3]) await inbox.upsertFan("acct_a", String(id), { username: `fan${id}`, name: `Fan ${id}` });
await inbox.upsertFan("acct_b", "9", { username: "other", name: "Other" });
await creator.createItem("acct_a", "fanlist", true, { name: "VIPs", ofId: null, count: 0 });
const list = (await db.one<{ id: number }>("SELECT id FROM creator_items WHERE account_id = 'acct_a' AND kind = 'fanlist'"))!.id;
const count = async () => ((await db.one<{ data: { count: number } }>("SELECT data FROM creator_items WHERE id = ?", [list]))!.data.count);

test("fans are put on a list by hand and taken off again, and the list keeps its size", async () => {
  assert.deepEqual(await creator.changeListMembers("acct_a", list, ["1", "2"], "add"), { changed: 2, count: 2 });
  assert.equal(await count(), 2);
  assert.equal((await creator.changeListMembers("acct_a", list, ["2", "3"], "add")).changed, 1); // 2 was already on it
  assert.equal((await creator.changeListMembers("acct_a", list, ["1"], "remove")).count, 2);
  assert.equal((await creator.changeListMembers("acct_a", list, ["1"], "remove")).changed, 0); // not on it any more
});

test("only this account's fans can be added, and only to this account's lists", async () => {
  assert.equal((await creator.changeListMembers("acct_a", list, ["9", "nobody"], "add")).changed, 0); // acct_b's fan and an unknown id
  await assert.rejects(() => creator.changeListMembers("acct_b", list, ["9"], "add"), { status: 404 }); // a list of another account
});

test("a list's members can be shown on their own", async () => {
  const shown = await creator.previewFans("acct_a", { match: "all", rules: [] }, "", { page: 1, size: 10, desc: true }, list);
  assert.deepEqual(shown.fans.map((f) => f.id).sort(), ["2", "3"]);
  assert.equal((await creator.previewFans("acct_a", { match: "all", rules: [] }, "", { page: 1, size: 10, desc: true }, list + 999)).total, 0); // a list that is not there has no members
});

test("the fans table: sorted by a column in either direction, the list names beside each fan, and the subscription tabs as a rule", async () => {
  await db.run("UPDATE fans SET subscribed_at = ?, total_spend = ?, expires_at = ? WHERE account_id = 'acct_a' AND fan_id = '1'", [3000, 10, Date.now() + 86_400_000]);
  await db.run("UPDATE fans SET subscribed_at = ?, total_spend = ?, expires_at = ? WHERE account_id = 'acct_a' AND fan_id = '2'", [1000, 30, Date.now() - 86_400_000]);
  await db.run("UPDATE fans SET subscribed_at = NULL, total_spend = ?, expires_at = NULL WHERE account_id = 'acct_a' AND fan_id = '3'", [20]);
  await creator.changeListMembers("acct_a", list, ["2", "3"], "add");
  const all = { match: "all" as const, rules: [] };
  const ids = async (sort: "spend" | "joined" | "name", desc: boolean, rules: unknown = all) => (await creator.previewFans("acct_a", rules, "", { page: 1, size: 50, desc, sort })).fans.map((f) => f.id);
  assert.deepEqual(await ids("spend", true), ["2", "3", "1"]);
  assert.deepEqual(await ids("joined", false), ["2", "1", "3"]); // a fan without a join date goes last in both directions
  assert.deepEqual(await ids("joined", true), ["1", "2", "3"]);
  assert.deepEqual(await ids("name", false), ["1", "2", "3"]);
  const fans = (await creator.previewFans("acct_a", all, "", { page: 1, size: 50, desc: true, sort: "spend" })).fans;
  assert.deepEqual(fans.find((f) => f.id === "2")!.lists, ["VIPs"]);
  assert.deepEqual(fans.find((f) => f.id === "1")!.lists, []);
  const tab = (yes: boolean) => ({ match: "all" as const, rules: [{ field: "expired", op: "=", value: yes ? "yes" : "no" }] });
  assert.deepEqual(await ids("spend", true, tab(true)), ["2"]); // Expired
  assert.deepEqual(await ids("spend", true, tab(false)), ["3", "1"]); // Subscribed: not expired (a fan whose end we do not know counts as subscribed)
});
