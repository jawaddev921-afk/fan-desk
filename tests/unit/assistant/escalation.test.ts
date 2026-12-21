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
const { runEscalations } = await import("../../../src/features/assistant/service.ts");

after(async () => {
  await closeAppPool();
  await pg.stop();
});

const owner = (await users.insertUser("o@esc.test", "x", "Olga")).id;
await accounts.insertConnection(owner, { keyEnc: encrypt("ofmapi_test_key_000000000000"), last4: "0000", teamName: null, teamSlug: null, credits: null, webhookToken: "e".repeat(24), webhookSecretEnc: encrypt("s") });
const A = "acct_esc";
await accounts.insertAccount(A, owner, "esc", "Esc", "{}");
const member = async (email: string, role: string) => {
  const id = (await users.insertUser(email, "x", role)).id;
  await svc.joinTeam(id, await svc.teamInvite(owner));
  await svc.approveMember(owner, id, [A], role);
  return id;
};
const [tm, sup, chatter] = [await member("tm@esc.test", "Team Manager"), await member("sup@esc.test", "Supervisor"), await member("ch@esc.test", "Chatter")];
const MIN = 60_000;
let clock = 0;
const fan = async (id: string, mode: string, minutesAgo: number, dir = "in") => {
  const at = Date.now() + clock * MIN - minutesAgo * MIN; // the tests move a clock forward instead of waiting
  await db.run("INSERT INTO fans (account_id, fan_id, username, name, mode, last_message_at) VALUES (?, ?, ?, ?, ?, ?)", [A, id, `u${id}`, `Fan ${id}`, mode, at]);
  await db.run("INSERT INTO messages (account_id, fan_id, direction, source, text, created_at) VALUES (?, ?, ?, 'fan', 'hi', ?)", [A, id, dir, at]);
  return at;
};
const alertsOf = async (u: number) => (await svc.myAlerts(u)).items.map((i) => [i.level, i.text]);
const tick = async (advanceMin: number) => { clock += advanceMin; return runEscalations(Date.now() + clock * MIN); };

test("a chat waiting for a person is alerted up the ladder: Team Manager at the target, Supervisor at twice, Owner at four times", async () => {
  await fan("w1", "human", 0); // the fan wrote just now
  assert.equal(await tick(5), 0); // 5 minutes: inside the default target of 10
  assert.equal(await tick(6), 1); // 11 minutes: the Team Manager
  assert.deepEqual(await alertsOf(tm), [[1, "Fan w1 has waited 11 minutes for a reply."]]);
  assert.deepEqual(await alertsOf(sup), []);
  await tick(10); // 21 minutes: the Supervisor
  assert.equal((await alertsOf(sup)).length, 1);
  assert.equal((await alertsOf(owner)).length, 0);
  await tick(20); // 41 minutes: the Owner
  assert.equal((await alertsOf(owner)).length, 1);
  assert.equal(await tick(5), 0); // nothing new: each person is told once per wait
  assert.deepEqual([(await svc.myAlerts(tm)).unread, (await svc.myAlerts(chatter)).unread], [1, 0]);
  await svc.readMyAlerts(tm);
  assert.equal((await svc.myAlerts(tm)).unread, 0);
});

test("a chat nobody has to answer is not an alert: answered, Jazz still handling it, or too old", async () => {
  await db.run("DELETE FROM fans WHERE account_id = ?", [A]);
  await db.run("DELETE FROM messages WHERE account_id = ?", [A]);
  await db.run("DELETE FROM team_alerts");
  await accounts.setAiEnabled(A, true);
  await fan("a1", "assistant", 14); // Jazz is on and will answer, no draft waiting
  await fan("a2", "human", 14, "out"); // the last message is ours
  await fan("a3", "human", 3 * 24 * 60); // three days old
  assert.equal(await tick(1), 0);
  await fan("a4", "human", 14); // a person has this one: past the 10-minute target, so the Team Manager hears
  assert.equal(await tick(1), 1);
  await db.run("INSERT INTO outbox (id, account_id, fan_id, text, source, status, created_at, updated_at) VALUES ('dr1', ?, 'a1', 'hey', 'assistant', 'draft', 1, 1)", [A]);
  assert.equal(await tick(1), 1); // a draft is waiting for approval: now a1 counts too
});

test("the reply target is the Team Manager's to set, and it moves the ladder", async () => {
  await assert.rejects(svc.setReplyTarget(chatter, 5), /do not have permission/);
  await assert.rejects(svc.setReplyTarget(tm, 0), /between 1 and 240/);
  await svc.setReplyTarget(tm, 30);
  assert.deepEqual(await svc.replyTarget(tm), { minutes: 30, canEdit: true });
  assert.deepEqual(await svc.replyTarget(chatter), { minutes: 30, canEdit: false });
  await db.run("DELETE FROM fans WHERE account_id = ?", [A]);
  await db.run("DELETE FROM messages WHERE account_id = ?", [A]);
  await db.run("DELETE FROM team_alerts");
  await fan("t1", "human", 0);
  assert.equal(await tick(20), 0); // 20 minutes, target 30
  assert.ok((await tick(15)) > 0); // 35 minutes
});

test("an empty rung is skipped and someone who is away is not told: the alert still reaches someone", async () => {
  await db.run("DELETE FROM fans WHERE account_id = ?", [A]);
  await db.run("DELETE FROM messages WHERE account_id = ?", [A]);
  await db.run("DELETE FROM team_alerts");
  await svc.giveLeave(owner, tm, { startsAt: Date.now() - 1000, endsAt: Date.now() + 86_400_000 }); // the Team Manager is away
  await fan("s1", "human", 0);
  await tick(31);
  assert.deepEqual([(await alertsOf(tm)).length, (await alertsOf(sup)).length], [0, 1]); // the Supervisor hears at the first rung
});

test("asking for help tells the Team Manager (the next rung when none can be reached), never the person asking, and not too often", async () => {
  await db.run("DELETE FROM team_alerts");
  await db.run("DELETE FROM team_leave");
  const ask = (by: number, note = "") => svc.askForHelp(by, { ownerId: owner, accountId: A, fanId: "h1", fanLabel: "Fan h1", note });
  assert.equal(await ask(chatter, "wants a custom video"), 1);
  assert.deepEqual(await alertsOf(tm), [[0, "Chatter needs help with Fan h1: wants a custom video"]]);
  assert.deepEqual(await alertsOf(chatter), []); // the one asking is not told
  assert.deepEqual(await alertsOf(sup), []); // the Supervisor is not bothered while a Team Manager is there

  await svc.giveLeave(owner, tm, { startsAt: Date.now() - 1000, endsAt: Date.now() + 86_400_000 }); // the Team Manager goes away
  assert.equal(await ask(chatter), 1);
  assert.equal((await alertsOf(sup)).length, 1); // now the Supervisor hears
  assert.equal(await ask(sup), 1); // the Supervisor asking: the Owner is the next one up
  assert.equal((await alertsOf(owner)).length, 1);
  await ask(chatter); // the third time in ten minutes is the last
  await assert.rejects(ask(chatter), /already asked a few times/);
});

const fresh = async () => {
  await db.run("DELETE FROM team_alerts");
  await db.run("DELETE FROM team_leave");
  await db.run("DELETE FROM fans WHERE account_id = ?", [A]);
  await db.run("DELETE FROM messages WHERE account_id = ?", [A]);
};
const holds = (fanId: string, user: number | null) => db.run("UPDATE fans SET assigned_user_id = ? WHERE account_id = ? AND fan_id = ?", [user, A, fanId]);

test("the chatter who holds a late chat is reminded first, at half the reply target; the ladder above them is not changed", async () => {
  await fresh();
  await svc.setReplyTarget(tm, 10);
  await fan("r1", "human", 0);
  await holds("r1", chatter);
  await tick(4); // 4 minutes: under half of 10
  assert.deepEqual(await alertsOf(chatter), []);
  await tick(2); // 6 minutes: the chatter hears
  assert.deepEqual((await alertsOf(chatter)).map(([l]) => l), [4]);
  assert.match((await alertsOf(chatter))[0]![1] as string, /Fan r1 is waiting for your reply/);
  assert.deepEqual(await alertsOf(tm), []); // the Team Manager hears at the target, not before
  await tick(5); // 11 minutes
  assert.deepEqual((await alertsOf(tm)).map(([l]) => l), [1]);
  assert.equal((await alertsOf(chatter)).length, 1); // still one reminder for this wait

  await fresh();
  await fan("r2", "human", 0);
  await holds("r2", chatter);
  await svc.giveLeave(owner, chatter, { startsAt: Date.now() - 1000, endsAt: Date.now() + 86_400_000 }); // the chatter is away
  await tick(7);
  assert.deepEqual(await alertsOf(chatter), []); // not bothered while away
});

test("a nudge goes from the person above to the one below, never sideways or up, and not twice in ten minutes", async () => {
  await fresh();
  await fan("n1", "human", 20); await holds("n1", chatter);
  await fan("n2", "human", 20); await holds("n2", chatter);
  await fan("n3", "human", 20); await holds("n3", null);
  const nudge = (by: number, fanId: string, to: "chatter" | "manager") => svc.nudge(by, { accountId: A, fanId, to });

  assert.equal(await nudge(tm, "n1", "chatter"), 1); // the Team Manager nudges the chatter who holds it
  const got = (await svc.myAlerts(chatter)).items[0]!;
  assert.deepEqual([got.level, got.heldBy], [4, "Chatter"]);
  assert.match(got.text, /Team Manager asks you to deal with Fan n1 \(waiting \d+ minutes\)/);
  await assert.rejects(nudge(tm, "n1", "chatter"), /Already nudged/); // once in ten minutes per chat

  await assert.rejects(nudge(tm, "n2", "manager"), /do not have permission/); // a Team Manager does not nudge a peer
  await assert.rejects(nudge(chatter, "n2", "chatter"), /do not have permission/); // a chatter nudges nobody
  assert.equal(await nudge(sup, "n2", "manager"), 1); // the Supervisor nudges the Team Manager
  assert.match((await svc.myAlerts(tm)).items[0]!.text, /Supervisor asks you to deal with Fan n2/);

  await assert.rejects(nudge(tm, "n3", "chatter"), /Nobody holds this chat/); // nobody to nudge: give it to a chatter
  await holds("n3", chatter);
  await svc.giveLeave(owner, chatter, { startsAt: Date.now() - 1000, endsAt: Date.now() + 86_400_000 });
  await assert.rejects(nudge(tm, "n3", "chatter"), /chatter is away/);
  await svc.giveLeave(owner, tm, { startsAt: Date.now() - 1000, endsAt: Date.now() + 86_400_000 }); // and the Team Manager is away too
  await fan("n4", "human", 20);
  await assert.rejects(nudge(sup, "n4", "manager"), /no Team Manager to nudge/);
  await assert.rejects(nudge(owner, "nope", "chatter"), /Not found/); // a chat that does not exist
});

test("only recent chats raise alerts: a chat that has waited for hours is history, so switching this on does not flood the team", async () => {
  await fresh();
  await svc.setReplyTarget(tm, 10);
  await fan("old1", "human", 7 * 60); // seven hours
  await fan("new1", "human", 5 * 60); // five hours
  await tick(11);
  const ids = (await svc.myAlerts(tm)).items.map((i) => i.fanId);
  assert.deepEqual(ids, ["new1"]);
});

test("a chatter's note can be passed to the Account Managers who see the account, and nobody else", async () => {
  await fresh();
  const am = await member("am@esc.test", "Account Manager");
  const note = (by: number) => svc.noteForAccountManagers(by, { ownerId: owner, accountId: A, fanId: "9", fanLabel: "Fan 9", note: "loves voice notes" });
  assert.equal(await note(chatter), 1);
  const got = (await svc.myAlerts(am)).items[0]!;
  assert.deepEqual([got.level, got.text], [5, "Chatter noted about Fan 9: loves voice notes"]);
  assert.deepEqual([(await svc.myAlerts(tm)).items.length, (await svc.myAlerts(chatter)).items.length], [0, 0]); // not the managers above, not the writer
  assert.equal(await note(am), 0); // the Account Manager writing it is not told their own note
  await svc.giveLeave(owner, am, { startsAt: Date.now() - 1000, endsAt: Date.now() + 86_400_000 });
  assert.equal(await note(chatter), 0); // nobody to tell while the Account Manager is away
});
