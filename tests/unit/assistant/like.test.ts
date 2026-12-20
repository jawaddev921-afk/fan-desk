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
const inbox = await import("../../../src/features/inbox/service.ts");
const { startAssistant } = await import("../../../src/features/assistant/service.ts");
startAssistant({ loop: false });

after(async () => {
  await closeAppPool();
  await pg.stop();
});

const user = await users.insertUser("like@example.com", "x");
await accounts.insertConnection(user.id, { keyEnc: encrypt("ofmapi_test_key_000000000000"), last4: "0000", teamName: null, teamSlug: null, credits: null, webhookToken: "t".repeat(24), webhookSecretEnc: encrypt("s") });
const A = "acct_like";
await accounts.insertAccount(A, user.id, "like", "Like", "{}");
await accounts.setAiEnabled(A, true);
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
