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
const svc = await import("../../../src/features/accounts/service.ts");
const inbox = await import("../../../src/features/inbox/service.ts");
const inboxQ = await import("../../../src/features/inbox/queries.ts");

after(async () => {
  await closeAppPool();
  await pg.stop();
});

const owner = (await users.insertUser("o@hand.test", "x", "Olga")).id;
await accounts.insertConnection(owner, { keyEnc: encrypt("ofmapi_test_key_000000000000"), last4: "0000", teamName: null, teamSlug: null, credits: null, webhookToken: "h".repeat(24), webhookSecretEnc: encrypt("s") });
const A = "acct_hand";
await accounts.insertAccount(A, owner, "hand", "Hand", "{}");
const member = async (email: string, role: string) => {
  const id = (await users.insertUser(email, "x", role)).id;
  await svc.joinTeam(id, await svc.teamInvite(owner));
  await svc.approveMember(owner, id, [A], role);
  return id;
};
const [tm, chatter] = [await member("tm@hand.test", "Team Manager"), await member("ch@hand.test", "Chatter")];

test("a chat given to a chatter tells him who gave it, the fan, what he spent, why a person had to take it and his last words", async () => {
  await db.run("INSERT INTO fans (account_id, fan_id, username, name, mode, handoff_reason, total_spend, last_message_at) VALUES (?, 'f1', 'sam', 'Sam', 'human', 'asked for a custom video', 120.4, ?)", [A, Date.now()]);
  await db.run("INSERT INTO messages (account_id, fan_id, direction, source, text, created_at) VALUES (?, 'f1', 'in', 'fan', 'can you make me a custom video', ?)", [A, Date.now()]);
  await db.run("INSERT INTO messages (account_id, fan_id, direction, source, text, created_at) VALUES (?, 'f1', 'out', 'assistant', 'let me check babe', ?)", [A, Date.now() + 1]);
  const fan = (await inboxQ.getFan(A, "f1"))!;
  const summary = await inbox.handoffSummary(A, fan);
  assert.equal(summary, 'Sam. Spent $120. Why a person: asked for a custom video. Last from him: "can you make me a custom video"');
  assert.equal(await svc.handOffChat(tm, chatter, { ownerId: owner, accountId: A, fanId: "f1", summary }), 1);
  const got = (await svc.myAlerts(chatter)).items[0]!;
  assert.deepEqual([got.level, got.fanId], [6, "f1"]);
  assert.ok(got.text.startsWith("Team Manager gave you Sam."));
});

test("a chatter who gives himself a chat is not told, and a chat with nothing special has a short summary", async () => {
  await db.run("INSERT INTO fans (account_id, fan_id, username, name, mode, total_spend, last_message_at) VALUES (?, 'f2', 'kim', NULL, 'assistant', 0, ?)", [A, Date.now()]);
  assert.equal(await svc.handOffChat(chatter, chatter, { ownerId: owner, accountId: A, fanId: "f2", summary: "x" }), 0);
  assert.equal(await inbox.handoffSummary(A, (await inboxQ.getFan(A, "f2"))!), "kim.");
});

test("the Account Manager sees why chats went to a person: the same reason counted together, most common first, only this account and the last 30 days", async () => {
  const DAY = 86_400_000;
  const log = (account: string, detail: string, ago = 0) => db.run("INSERT INTO team_activity (owner_id, actor_id, action, detail, created_at, account_id, severity) VALUES (?, NULL, 'fan.escalated', ?, ?, ?, 'important')", [owner, detail, Date.now() - ago, account]);
  await log(A, "Sam: asked for a custom video");
  await log(A, "Kim: Asked for a custom video.");
  await log(A, "Lee: custom   video asked for"); // a different wording stays its own line
  await log(A, "Max: wants to meet in person");
  await log(A, "Old: asked for a custom video", 40 * DAY); // too old
  await log("acct_other", "Zed: asked for a custom video"); // another account
  const got = await svc.escalationReasons(owner, A);
  assert.equal(got[0]!.reason.toLowerCase(), "asked for a custom video"); // the most common first, "Asked…." and "asked…" counted together
  assert.equal(got[0]!.count, 2);
  assert.deepEqual(got.slice(1).map((g) => [g.reason.toLowerCase(), g.count]).sort(), [["custom video asked for", 1], ["wants to meet in person", 1]]);
});

test("a Team Manager can give a chat to a chatter although only the Chatter role holds inbox.notes", async () => {
  const handlers = await import("../../../src/features/inbox/handlers.ts");
  await db.run("INSERT INTO fans (account_id, fan_id, username, name, mode, total_spend, last_message_at) VALUES (?, '7001', 'amy', 'Amy', 'human', 0, ?)", [A, Date.now()]);
  const ctx = (userId: number, body: Record<string, unknown>) => ({ user: { id: userId, email: "x", name: null }, params: { accountId: A, fanId: "7001" }, json: async () => body, text: async () => "", headers: new Headers(), req: new Request("http://x"), url: new URL("http://x") });
  await handlers.nicknameHandler(ctx(tm, { assignedUserId: chatter }) as never);
  assert.equal((await inboxQ.getFan(A, "7001"))!.assigned_user_id, chatter);
  await assert.rejects(async () => handlers.nicknameHandler(ctx(tm, { nickname: "Ace" }) as never), /Not found/); // notes stay with the chatter
});
