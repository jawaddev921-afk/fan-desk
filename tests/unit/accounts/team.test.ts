import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeAppPool, startTestDb } from "../../support/pgserver.ts";

const pg = await startTestDb();
process.env.DATABASE_URL = pg.url;
process.env.DB_POOL_MAX = "1";
process.env.APP_SECRET ||= "ab".repeat(32);
const { db } = await import("../../../src/lib/db.ts");
const q = await import("../../../src/features/accounts/queries.ts");
const svc = await import("../../../src/features/accounts/service.ts");

after(async () => {
  await closeAppPool();
  await pg.stop();
});

const id = async (email: string) => (await db.one<{ id: number }>("SELECT id FROM users WHERE email = ?", [email]))!.id;
let owner = 0, other = 0, chatter = 0;
const A1 = "acct_aaaaaaaaaaaaaaaaaaaaaa", A2 = "acct_bbbbbbbbbbbbbbbbbbbbbb", A3 = "acct_cccccccccccccccccccccc";

test("setup: an owner with two accounts, another owner with one, and a chatter without a key", async () => {
  await db.run("INSERT INTO users (email, pw_hash, name, created_at) VALUES ('o@t.test','x','O',1), ('p@t.test','x','P',1), ('c@t.test','x','C',1)");
  [owner, other, chatter] = [await id("o@t.test"), await id("p@t.test"), await id("c@t.test")];
  for (const u of [owner, other]) await q.insertConnection(u, { keyEnc: "x", last4: "1234", teamName: null, teamSlug: null, credits: null, webhookToken: `tok${u}`.padEnd(24, "x"), webhookSecretEnc: "x" });
  await q.insertAccount(A1, owner, "a1", "A1", "{}");
  await q.insertAccount(A2, owner, "a2", "A2", "{}");
  await q.insertAccount(A3, other, "a3", "A3", "{}");
});

test("a bad invite code is refused; a good one makes a pending member who sees nothing yet", async () => {
  await assert.rejects(svc.joinTeam(chatter, "nope"), /not valid/);
  const code = await svc.teamInvite(owner);
  assert.equal(await svc.teamInvite(owner), code); // the same link until it is replaced
  await svc.joinTeam(chatter, code);
  await assert.rejects(svc.joinTeam(chatter, code), /already asked/);
  assert.equal((await q.membershipOf(chatter))?.status, "pending");
  assert.equal(await q.accessibleAccount(chatter, A1), undefined);
  assert.deepEqual(await q.accountsOfMember(chatter), []);
});

test("an owner cannot join a team, and a chatter cannot add a key", async () => {
  await assert.rejects(svc.joinTeam(other, await svc.teamInvite(owner)), /own OFMAPI key/);
  await assert.rejects(svc.saveApiKey(chatter, "ofmapi_" + "a".repeat(30)), /joined a team/);
});

test("approving gives access to the assigned accounts only, never to another owner's account", async () => {
  await assert.rejects(svc.approveMember(owner, chatter, [A3]), /only your own/); // A3 belongs to someone else
  await assert.rejects(svc.approveMember(other, chatter, [A3]), /Not found/); // this chatter is not in that team
  await svc.approveMember(owner, chatter, [A1]);
  assert.equal((await q.accessibleAccount(chatter, A1))?.account_id, A1);
  assert.equal(await q.accessibleAccount(chatter, A2), undefined); // not assigned
  assert.equal(await q.accessibleAccount(chatter, A3), undefined); // someone else's
  assert.equal(await q.ownedAccount(chatter, A1), undefined); // the owner-only check still refuses them
  assert.deepEqual((await q.accountsOfMember(chatter)).map((a) => a.account_id), [A1]);
});

test("a new invite link kills the old one; removing a chatter ends access at once", async () => {
  const old = await svc.teamInvite(owner);
  const fresh = await svc.teamInvite(owner, true);
  assert.notEqual(old, fresh);
  await assert.rejects(svc.joinTeam(await id("p@t.test"), old), /own OFMAPI key|not valid/);
  await q.removeMember(other, chatter); // another owner cannot remove them
  assert.equal((await q.accessibleAccount(chatter, A1))?.account_id, A1);
  await q.removeMember(owner, chatter);
  assert.equal(await q.accessibleAccount(chatter, A1), undefined);
  assert.equal(await q.membershipOf(chatter), undefined);
});

test("the owner's accounts leaving (disconnect) also ends a chatter's access", async () => {
  const code = await svc.teamInvite(owner);
  await svc.joinTeam(chatter, code);
  await svc.approveMember(owner, chatter, [A1, A2]);
  await q.deleteAccountsOfUser(owner);
  assert.deepEqual(await q.accountsOfMember(chatter), []);
});

test("a member's role and permission checkboxes are saved and checked on each action", async () => {
  await db.run("INSERT INTO users (email, pw_hash, name, created_at) VALUES ('d@t.test','x','D',1)");
  const limited = await id("d@t.test");
  await svc.joinTeam(limited, await svc.teamInvite(other));
  await svc.approveMember(other, limited, [A3], "Analyst", ["inbox.view"]);
  const saved = (await q.membersOf(other)).find((m) => m.user_id === limited);
  assert.equal(saved?.role, "Analyst");
  // seeing the inbox is only that: no replying, notes or approving come with it
  assert.deepEqual(saved?.permissions, ["inbox.view"]);
  assert.equal((await q.accessibleAccount(limited, A3, "inbox.view"))?.account_id, A3);
  assert.equal(await q.accessibleAccount(limited, A3, "jazz.use"), undefined);
  // replying and approving need to see the chat, so they bring "OnlyFans Inbox"; nothing else is added
  await svc.approveMember(other, limited, [A3], "Chatter", ["inbox.reply", "outbox.approve"]);
  const changed = (await q.membersOf(other)).find((m) => m.user_id === limited);
  assert.equal(changed?.role, "Chatter");
  assert.deepEqual(changed?.permissions, ["inbox.view", "inbox.reply", "outbox.approve"]);
  assert.equal((await q.accessibleAccount(limited, A3, "inbox.reply"))?.account_id, A3);
  assert.equal(await q.accessibleAccount(limited, A3, "jazz.use"), undefined);
  // unknown keys are ignored by normalization (older rows stay usable)
  await svc.approveMember(other, limited, [A3], "Chatter", ["inbox.view", "made.up"]);
  const afterUnknown = (await q.membersOf(other)).find((m) => m.user_id === limited);
  assert.deepEqual(afterUnknown?.permissions, ["inbox.view"]);
});

test("a role table edit really removes access: no permission is silently put back", async () => {
  const role = await svc.createTeamRole(owner, { name: "Reader", permissions: ["inbox.view"] });
  assert.deepEqual(role.permissions, ["inbox.view"]); // a reader only reads
  const noInbox = await svc.updateTeamRole(owner, role.id, { permissions: ["jazz.use"] }); // what the table sends when "OnlyFans Inbox" is unticked
  assert.deepEqual(noInbox.permissions, ["jazz.use"]);
  const stored = (await q.rolesOf(owner)).find((r) => r.id === role.id);
  assert.deepEqual(stored?.permissions, ["jazz.use"]);
});

test("the activity log records who changed what, newest first; the performance table counts sent replies", async () => {
  await db.run("INSERT INTO users (email, pw_hash, name, created_at) VALUES ('z@t.test','x','Zed',1)");
  const zed = await id("z@t.test");
  const A4 = "acct_dddddddddddddddddddddd";
  await q.insertAccount(A4, owner, "a4", "A4", "{}"); // earlier tests may have changed A1
  await svc.joinTeam(zed, await svc.teamInvite(owner));
  await svc.approveMember(owner, zed, [A4], "Chatter");
  await svc.removeTeamMember(owner, zed);
  await svc.restoreTeamMember(owner, zed);
  const log = await svc.teamActivity(owner);
  assert.deepEqual(log.slice(0, 4).map((l) => l.action), ["member.restored", "member.removed", "member.approved", "member.requested"]);
  assert.match(log[2]!.detail, /Zed approved as Chatter/);
  assert.equal(log[0]!.actor, "O"); // the owner did it
  assert.ok(!(await svc.teamActivity(other)).some((l) => /Zed/.test(l.detail))); // another owner sees none of it

  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;
  const row = (n: string, status: string, ageDays: number, by: number) => db.run("INSERT INTO outbox (id, account_id, fan_id, text, source, status, created_at, updated_at, approved_by) VALUES (?, ?, 'f1', 'hi', 'human', ?, ?, ?, ?)", [n, A4, status, now - ageDays * day, now - ageDays * day, by]);
  await row("p1", "sent", 1, zed);
  await row("p2", "sent", 10, zed);
  await row("p3", "sent", 40, zed); // outside 30 days
  await row("p4", "queued", 1, zed); // not sent yet
  const perf = (await svc.teamPerformance(owner, now)).find((r) => r.userId === zed);
  assert.deepEqual([perf?.sent7, perf?.sent30, perf?.assigned], [1, 2, 0]);
});

test("a role may hold every permission (the request body must not refuse a full list)", async () => {
  const { TEAM_PERMISSIONS } = await import("../../../src/features/accounts/types.ts");
  const { RolePatchBody } = await import("../../../src/features/accounts/schema.ts");
  assert.ok(TEAM_PERMISSIONS.length > 20);
  assert.doesNotThrow(() => RolePatchBody.parse({ permissions: [...TEAM_PERMISSIONS] }));
});

test("a chat event is stored with its account, fan and severity", async () => {
  await svc.recordEvent(owner, null, "fan.escalated", "Ivy: tip $20", { accountId: A1, fanId: "f9", severity: "important" });
  const top = (await svc.teamActivity(owner))[0]!;
  assert.deepEqual([top.action, top.severity, top.accountId, top.fanId, top.actor], ["fan.escalated", "important", A1, "f9", null]);
});

test("auto-send is its own permission: a Supervisor can turn it on and resume it, an Account Manager cannot, but can pause it", async () => {
  const handlers = await import("../../../src/features/accounts/handlers.ts");
  const A5 = "acct_eeeeeeeeeeeeeeeeeeeeee";
  await q.insertAccount(A5, owner, "a5", "A5", "{}");
  await db.run("INSERT INTO users (email, pw_hash, name, created_at) VALUES ('am@t.test','x','Amy',1), ('sv@t.test','x','Sven',1)");
  const [am, sv] = [await id("am@t.test"), await id("sv@t.test")];
  for (const [u, role] of [[am, "Account Manager"], [sv, "Supervisor"]] as const) {
    await svc.joinTeam(u, await svc.teamInvite(owner));
    await svc.approveMember(owner, u, [A5], role);
  }
  const ctx = (userId: number, body: Record<string, unknown>) => ({ user: { id: userId, email: "x", name: null }, params: { accountId: A5 }, json: async () => body, text: async () => "", headers: new Headers(), req: new Request("http://x"), url: new URL("http://x") });
  const patch = (mode: "draft" | "auto") => ({ name: "A5", persona: "warm", menu: [], rules: [], humanSpendThreshold: 100, ai_enabled: false, send_mode: mode });

  await assert.rejects(async () => handlers.updateAccountHandler(ctx(am, patch("auto"))), /do not have permission/); // she may edit settings, not switch on auto-send
  assert.equal((await q.getAccount(A5))?.send_mode, "draft");
  await handlers.updateAccountHandler(ctx(sv, patch("auto")));
  assert.equal((await q.getAccount(A5))?.send_mode, "auto");

  await handlers.autoPauseHandler(ctx(am, { paused: true, reason: "check the menu" })); // anyone who may turn Jazz off can stop it
  assert.equal((await q.getAccount(A5))?.auto_pause_reason, "check the menu");
  await assert.rejects(async () => handlers.autoPauseHandler(ctx(am, { paused: false })), /do not have permission/);
  await handlers.autoPauseHandler(ctx(sv, { paused: false }));
  assert.equal((await q.getAccount(A5))?.auto_paused_at ?? null, null);

  // the two switches on the Creator tab follow the same rule: choosing auto-send, or switching on what already stands on auto-send, starts it
  const { flagsHandler } = await import("../../../src/features/creator/handlers.ts");
  const bump = async () => (await db.one<{ flags: { bump: boolean } }>("SELECT flags FROM creator_bio WHERE account_id = ?", [A5]))?.flags.bump ?? false;
  await assert.rejects(async () => flagsHandler(ctx(am, { bumpMode: "auto" })), /permission to start auto-send/);
  await flagsHandler(ctx(sv, { bumpMode: "auto" }));
  await assert.rejects(async () => flagsHandler(ctx(am, { bump: true })), /permission to start auto-send/);
  assert.equal(await bump(), false);
  await flagsHandler(ctx(sv, { bump: true }));
  await flagsHandler(ctx(am, { bump: false })); // stopping is always allowed
  assert.equal(await bump(), false);
  await flagsHandler(ctx(am, { bump: true, bumpMode: "draft" })); // on Draft she may
  assert.deepEqual([await bump(), (await q.getAccount(A5))?.bump_mode], [true, "draft"]);

  // a Supervisor made before the permission existed gets it from the migration, and the built-in lists agree
  const roles = await q.rolesOf(owner);
  assert.ok(roles.find((r) => r.name === "Supervisor")?.permissions.includes("izzy.enable_auto"));
  assert.ok(!roles.find((r) => r.name === "Account Manager")?.permissions.includes("izzy.enable_auto"));
});

test("the message library: a Chatter can read and use it but not change it; an Account Manager can", async () => {
  const lib = await import("../../../src/features/library/handlers.ts");
  const A6 = "acct_ffffffffffffffffffffff";
  await q.insertAccount(A6, owner, "a6", "A6", "{}");
  await db.run("INSERT INTO users (email, pw_hash, name, created_at) VALUES ('ch2@t.test','x','Chi',1), ('am2@t.test','x','Amir',1)");
  const [ch, am] = [await id("ch2@t.test"), await id("am2@t.test")];
  for (const [u, role] of [[ch, "Chatter"], [am, "Account Manager"]] as const) {
    await svc.joinTeam(u, await svc.teamInvite(owner));
    await svc.approveMember(owner, u, [A6], role);
  }
  const ctx = (userId: number, body: Record<string, unknown> = {}, params: Record<string, string> = {}) => ({ user: { id: userId, email: "x", name: null }, params, json: async () => body, text: async () => "", headers: new Headers(), req: new Request("http://x"), url: new URL("http://x") });

  await lib.libraryHandler(ctx(ch)); // reading is fine
  await assert.rejects(async () => lib.addMessageHandler(ctx(ch, { title: "hello", text: "hi {name}" })), /do not have permission/);
  await assert.rejects(async () => lib.addFolderHandler(ctx(ch, { name: "VIP" })), /do not have permission/);
  await assert.rejects(async () => lib.saveSettingsHandler(ctx(ch, { fallbackName: "babe", capitalize: true })), /do not have permission/);
  await lib.addMessageHandler(ctx(am, { title: "hello", text: "hi {name}" }));
  const seen = (await lib.libraryHandler(ctx(ch))) as { messages: { id: number; title: string }[] };
  assert.deepEqual(seen.messages.map((m) => m.title), ["hello"]); // the chatter sees what the manager added
  await assert.rejects(async () => lib.deleteMessageHandler(ctx(ch, {}, { id: String(seen.messages[0]!.id) })), /do not have permission/);
  await lib.deleteMessageHandler(ctx(am, {}, { id: String(seen.messages[0]!.id) }));
});

test("removing a member takes their chats off them (to another member or back to the queue) and out of the groups", async () => {
  const A7 = "acct_gggggggggggggggggggggg";
  await q.insertAccount(A7, owner, "a7", "A7", "{}");
  await db.run("INSERT INTO users (email, pw_hash, name, created_at) VALUES ('r1@t.test','x','Rita',1), ('r2@t.test','x','Raj',1), ('r3@t.test','x','Ravi',1)");
  const [rita, raj, ravi] = [await id("r1@t.test"), await id("r2@t.test"), await id("r3@t.test")];
  for (const u of [rita, raj, ravi]) {
    await svc.joinTeam(u, await svc.teamInvite(owner));
    await svc.approveMember(owner, u, [A7], "Chatter");
  }
  const give = (fan: string, to: number) => db.run("INSERT INTO fans (account_id, fan_id, username, name, assigned_user_id) VALUES (?, ?, ?, ?, ?)", [A7, fan, `u${fan}`, `Fan ${fan}`, to]);
  await give("f1", rita); await give("f2", rita); await give("f3", raj);
  const gid = await q.createGroup(owner, "Night team");
  await q.setGroupMembers(owner, gid, [rita, raj]);
  await q.setGroupWeights(owner, gid, [{ userId: rita, weight: 3 }, { userId: raj, weight: 1 }]);
  const held = (u: number) => db.one<{ n: number }>("SELECT COUNT(*)::int AS n FROM fans WHERE assigned_user_id = ?", [u]).then((r) => r!.n);

  assert.deepEqual(await svc.memberWork(owner, rita), { chats: 2 });
  await assert.rejects(svc.removeTeamMember(owner, rita, owner, rita), /active member who works chats/); // not to themselves
  await assert.rejects(svc.removeTeamMember(owner, rita, owner, other), /active member who works chats/); // not to someone from another team

  assert.equal(await svc.removeTeamMember(owner, rita, owner, raj), 2);
  assert.deepEqual([await held(rita), await held(raj)], [0, 3]);
  const g = (await q.groupsOf(owner)).find((x) => x.id === gid)!;
  assert.deepEqual(g.member_ids, [raj]); // Rita left the group and its weights
  assert.deepEqual(g.weights, [{ userId: raj, weight: 1 }]);

  assert.equal(await svc.removeTeamMember(owner, raj), 3); // no one picked: back to the queue
  assert.equal(await held(raj), 0);
  assert.equal((await db.one<{ n: number }>("SELECT COUNT(*)::int AS n FROM fans WHERE account_id = ? AND assigned_user_id IS NULL", [A7]))!.n, 3);

  const log = await svc.teamActivity(owner);
  assert.match(log[0]!.detail, /Raj removed, 3 chats back in the queue/);
  assert.match(log[1]!.detail, /Rita removed, 2 chats given to Raj/);
  assert.equal((await svc.teamActivity(owner))[0]!.severity, "important");
});

test("time off: a member asks, a manager decides, an approved leave that covers now makes them away, and away people are left out of assignments", async () => {
  const A8 = "acct_hhhhhhhhhhhhhhhhhhhhhh";
  await q.insertAccount(A8, owner, "a8", "A8", "{}");
  await db.run("INSERT INTO users (email, pw_hash, name, created_at) VALUES ('l1@t.test','x','Lena',1), ('l2@t.test','x','Leo',1), ('lm@t.test','x','Lou',1)");
  const [lena, leo, lou] = [await id("l1@t.test"), await id("l2@t.test"), await id("lm@t.test")];
  for (const [u, role] of [[lena, "Chatter"], [leo, "Chatter"], [lou, "Team Manager"]] as const) {
    await svc.joinTeam(u, await svc.teamInvite(owner));
    await svc.approveMember(owner, u, [A8], role);
  }
  const DAY = 86_400_000;
  const now = Date.now();
  const period = (fromDays: number, toDays: number) => ({ startsAt: now + fromDays * DAY, endsAt: now + toDays * DAY });

  // a request waits; the owner cannot ask; the dates must make sense; no doubling up
  await assert.rejects(svc.requestLeave(owner, period(1, 2)), /does not need/);
  await assert.rejects(svc.requestLeave(lena, { startsAt: now, endsAt: now - 1 }), /end must be after/);
  await assert.rejects(svc.requestLeave(lena, period(0, 90)), /up to 60 days/i);
  const req = await svc.requestLeave(lena, { ...period(-1, 2), reason: "family" });
  await assert.rejects(svc.requestLeave(lena, period(1, 3)), /already have time off/);
  let seen = await svc.listLeaves(lena);
  assert.deepEqual([seen.manager, seen.items.map((i) => [i.name, i.status, i.away])], [false, [["Lena", "pending", false]]]);
  assert.deepEqual((await svc.listLeaves(leo)).items, []); // a chatter sees only their own

  // a chatter cannot decide; the manager must give a reason to decline
  await assert.rejects(svc.decideLeave(lena, req, { action: "approve" }), /do not have permission/);
  await assert.rejects(svc.decideLeave(lou, req, { action: "decline", note: " " }), /Say why/);
  await svc.decideLeave(lou, req, { action: "approve" });
  await assert.rejects(svc.decideLeave(lou, req, { action: "approve" }), /already decided/);

  // approved and covering now: away, and left out of assignment lists
  seen = await svc.listLeaves(lou);
  assert.deepEqual([seen.manager, seen.items[0]!.away, seen.chatters >= 2], [true, true, true]);
  assert.deepEqual([...(await svc.awayNow(owner))], [lena]);
  await db.run("INSERT INTO fans (account_id, fan_id, username, name, assigned_user_id) VALUES (?, 'g1', 'ug1', 'G1', ?), (?, 'g2', 'ug2', 'G2', ?)", [A8, lena, A8, lena]);
  assert.equal((await svc.listLeaves(lou)).items[0]!.chats, 2); // the manager sees what she still holds

  // her chats can be handed on while she is away; not to someone who is away too
  await assert.rejects(svc.decideLeave(lou, req, { action: "move_chats", to: lena }), /not away/);
  await svc.decideLeave(lou, req, { action: "move_chats", to: leo });
  assert.equal((await db.one<{ n: number }>("SELECT COUNT(*)::int AS n FROM fans WHERE assigned_user_id = ?", [leo]))!.n, 2);

  // decline needs a reason and shows it to the chatter; a manager can mark someone away without a request; cancel ends it
  const second = await svc.requestLeave(leo, period(5, 6));
  await svc.decideLeave(lou, second, { action: "decline", note: "busy week" });
  assert.deepEqual((await svc.listLeaves(leo)).items.map((i) => [i.status, i.note]), [["declined", "busy week"]]);
  await assert.rejects(svc.giveLeave(leo, lena, period(0, 1)), /do not have permission/); // a chatter cannot mark others away
  await svc.giveLeave(lou, leo, period(0, 1));
  assert.deepEqual([...(await svc.awayNow(owner))].sort(), [lena, leo].sort());
  const mine = (await svc.listLeaves(lena)).items[0]!;
  await svc.decideLeave(lena, mine.id, { action: "cancel" });
  assert.deepEqual([...(await svc.awayNow(owner))], [leo]);

  // the log tells the story
  const actions = (await svc.teamActivity(owner)).slice(0, 8).map((l) => l.action);
  assert.ok(["leave.cancelled", "leave.approved", "leave.declined", "leave.chats_moved", "leave.requested"].every((a) => actions.includes(a)));
});

test("who may handle whom: a manager handles the roles below theirs, never a peer or a superior", async () => {
  const A9 = "acct_iiiiiiiiiiiiiiiiiiiiii";
  await q.insertAccount(A9, owner, "a9", "A9", "{}");
  await db.run("INSERT INTO users (email, pw_hash, name, created_at) VALUES ('h1@t.test','x','Hana',1), ('h2@t.test','x','Hugo',1), ('h3@t.test','x','Hope',1), ('h4@t.test','x','Hal',1), ('h5@t.test','x','Hera',1)");
  const [tm, tm2, am, sup, ch] = [await id("h1@t.test"), await id("h2@t.test"), await id("h3@t.test"), await id("h4@t.test"), await id("h5@t.test")];
  for (const [u, role] of [[tm, "Team Manager"], [tm2, "Team Manager"], [am, "Account Manager"], [sup, "Supervisor"]] as const) {
    await svc.joinTeam(u, await svc.teamInvite(owner));
    await svc.approveMember(owner, u, [A9], role);
  }
  await svc.joinTeam(ch, await svc.teamInvite(owner));

  await svc.approveMember(owner, ch, [A9], "Chatter", undefined, tm); // the Team Manager approves a chatter (this used to be refused)
  assert.equal((await q.getMemberRow(owner, ch))?.status, "active");
  await svc.patchMember(owner, ch, { tags: ["night"] }, tm); // and edits them
  await assert.rejects(svc.removeTeamMember(owner, tm2, tm), /do not have permission/); // not a peer
  await assert.rejects(svc.removeTeamMember(owner, am, tm), /do not have permission/); // not the Account Manager either
  await assert.rejects(svc.removeTeamMember(owner, sup, tm), /do not have permission/); // not a superior
  await assert.rejects(svc.removeTeamMember(owner, tm, ch), /do not have permission/); // a chatter manages nobody
  await svc.removeTeamMember(owner, tm2, sup); // a Supervisor handles the managers
  await svc.removeTeamMember(owner, ch, tm);
  assert.equal((await q.getRemovedMemberRow(owner, ch))?.user_id, ch);
});

test("the Team page shows each role only the parts it has a use for, and everyone can read their own numbers", async () => {
  const types = await import("../../../src/features/accounts/types.ts");
  const meOf = (role: string) => ({ role: role === "Owner" ? ("owner" as const) : ("chatter" as const), team: { role, permissions: [...(types.BUILTIN_ROLES.find((r) => r.name === role)?.permissions ?? types.TEAM_PERMISSIONS)] } });
  const ids = (role: string) => types.teamSections(meOf(role)).map((x) => x.id);
  assert.deepEqual(ids("Owner"), ["people", "work", "insights", "roles"]);
  assert.deepEqual(ids("Supervisor"), ["people", "work", "insights", "roles"]);
  assert.deepEqual(ids("Team Manager"), ["people", "work", "insights", "roles"]); // the built-in Team Manager manages roles and sees the numbers
  assert.deepEqual(ids("Account Manager"), ["people", "work"]);
  assert.deepEqual([types.defaultSection("Team Manager"), types.defaultSection("Supervisor"), types.defaultSection("Owner")], ["work", "people", "people"]);
  assert.ok(["Owner", "Supervisor", "Account Manager", "Team Manager", "Chatter"].every((r) => types.rolePurpose(r).length > 40));
  assert.match(types.rolePurpose("Analyst"), /role decides/); // a role without a text still says something

  const A10 = "acct_jjjjjjjjjjjjjjjjjjjjjj";
  await q.insertAccount(A10, owner, "a10", "A10", "{}");
  await db.run("INSERT INTO users (email, pw_hash, name, created_at) VALUES ('mp@t.test','x','Mina',1)");
  const mina = await id("mp@t.test");
  await svc.joinTeam(mina, await svc.teamInvite(owner));
  await svc.approveMember(owner, mina, [A10], "Chatter");
  assert.deepEqual(await svc.myPerformance(mina), { sent7: 0, sent30: 0, assigned: 0 });
  const now = Date.now();
  await db.run("INSERT INTO outbox (id, account_id, fan_id, text, source, status, approved_by, created_at, updated_at) VALUES ('mp1', ?, 'f', 't', 'human', 'sent', ?, ?, ?), ('mp2', ?, 'f', 't', 'human', 'sent', ?, ?, ?)", [A10, mina, now - 1000, now - 1000, A10, mina, now - 10 * 86_400_000, now - 10 * 86_400_000]);
  assert.deepEqual(await svc.myPerformance(mina, now), { sent7: 1, sent30: 2, assigned: 0 });
  assert.deepEqual(await svc.myPerformance(owner), { sent7: 0, sent30: 0, assigned: 0 }); // the owner is not a member: nothing of their own
});

test("the assignment overview counts every chat on the server, lists each chatter (even with none), and is for people who hand out chats", async () => {
  const inboxH = await import("../../../src/features/inbox/handlers.ts");
  const A11 = "acct_kkkkkkkkkkkkkkkkkkkkkk";
  await q.insertAccount(A11, owner, "a11", "A11", "{}");
  await db.run("INSERT INTO users (email, pw_hash, name, created_at) VALUES ('ao1@t.test','x','Ada',1), ('ao2@t.test','x','Bo',1)");
  const [ada, bo] = [await id("ao1@t.test"), await id("ao2@t.test")];
  for (const u of [ada, bo]) { await svc.joinTeam(u, await svc.teamInvite(owner)); await svc.approveMember(owner, u, [A11], "Chatter"); }
  const fan = (f: string, at: number | null, to: number | null) => db.run("INSERT INTO fans (account_id, fan_id, username, name, last_message_at, assigned_user_id) VALUES (?, ?, ?, ?, ?, ?)", [A11, f, `u${f}`, `Fan ${f}`, at, to]);
  await fan("c1", 1000, ada); await fan("c2", 1000, ada); await fan("c3", 1000, null); await fan("c4", null, null); // c4 never wrote: not a chat
  const ctx = (userId: number) => ({ user: { id: userId, email: "x", name: null }, params: { accountId: A11 }, json: async () => ({}), text: async () => "", headers: new Headers(), req: new Request("http://x"), url: new URL("http://x") });

  const r = (await inboxH.assignmentOverviewHandler(ctx(owner))) as { total: number; assigned: number; unassigned: number; by: { id: number; name: string; count: number }[] };
  assert.deepEqual([r.total, r.assigned, r.unassigned], [3, 2, 1]);
  assert.deepEqual(r.by[0], { id: ada, name: "Ada", count: 2 }); // the busiest first
  assert.deepEqual(r.by.find((x) => x.id === bo), { id: bo, name: "Bo", count: 0 }); // a chatter with none is still listed
  assert.ok(r.by.every((x) => x.id !== owner)); // managers are not chatters
  await assert.rejects(async () => inboxH.assignmentOverviewHandler(ctx(ada)), /Not found|do not have permission/); // a chatter does not hand out chats
});

test("who is here: online while the app is used, idle when it is only open, else last seen; only for people who manage the team", async () => {
  const h = await import("../../../src/features/accounts/handlers.ts");
  const { presenceOf } = await import("../../../src/features/accounts/types.ts");
  const [ada, bo] = [await id("ao1@t.test"), await id("ao2@t.test")];
  type Seen = Record<number, { state: string; seenAt: number | null }>;
  const asks = async (userId: number, q = "") => ((await h.alertsHandler({ user: { id: userId, email: "x", name: null }, params: {}, json: async () => ({}), text: async () => "", headers: new Headers(), req: new Request("http://x"), url: new URL(`http://x/${q}`) })) as { presence: Seen }).presence;
  assert.equal((await asks(owner))[ada]!.state, "offline");
  assert.deepEqual(await asks(ada, "?active"), {}); // a chatter is told nothing about the others
  await asks(bo);
  const now = await asks(owner);
  assert.deepEqual([now[ada]!.state, now[bo]!.state, now[owner]], ["online", "idle", undefined]);
  assert.equal(presenceOf({ seen_at: 1000, active_at: 1000 }, false, 1000 + 90_000).state, "offline");
  assert.equal(presenceOf({ seen_at: 1000, active_at: 1000 }, true, 1001).state, "away"); // time off wins
});

test("chatters answer chats: no other built-in role may reply, notes or approve, and a Supervisor takes a chat over (logged) before answering it", async () => {
  const types = await import("../../../src/features/accounts/types.ts");
  const inboxH = await import("../../../src/features/inbox/handlers.ts");
  const perms = (role: string) => types.BUILTIN_ROLES.find((r) => r.name === role)!.permissions;
  const answers = ["inbox.reply", "inbox.notes", "outbox.approve"] as const;
  assert.ok(answers.every((p) => perms("Chatter").includes(p)));
  for (const role of ["Account Manager", "Team Manager", "Supervisor"]) {
    assert.ok(perms(role).includes("inbox.view"), `${role} sees chats`);
    assert.ok(answers.every((p) => !perms(role).includes(p)), `${role} does not answer them`);
  }
  assert.ok(perms("Supervisor").includes("inbox.take_over") && !perms("Team Manager").includes("inbox.take_over") && !perms("Chatter").includes("inbox.take_over"));

  const A12 = "acct_llllllllllllllllllllll";
  await q.insertAccount(A12, owner, "a12", "A12", "{}");
  await db.run("INSERT INTO users (email, pw_hash, name, created_at) VALUES ('ca@t.test','x','Cara',1), ('su@t.test','x','Sue',1), ('ma@t.test','x','Max',1), ('tmm@t.test','x','Tom',1)");
  const [cara, sue, max, tom] = [await id("ca@t.test"), await id("su@t.test"), await id("ma@t.test"), await id("tmm@t.test")];
  for (const [u, role] of [[cara, "Chatter"], [sue, "Supervisor"], [max, "Account Manager"], [tom, "Team Manager"]] as const) {
    await svc.joinTeam(u, await svc.teamInvite(owner));
    await svc.approveMember(owner, u, [A12], role);
  }
  await db.run("INSERT INTO fans (account_id, fan_id, username, name, last_message_at, assigned_user_id) VALUES (?, '5001', 'u5001', 'Fan 5001', 1000, ?)", [A12, cara]);
  const ctx = (userId: number) => ({ user: { id: userId, email: `u${userId}@t.test`, name: null }, params: { accountId: A12, fanId: "5001" }, json: async () => ({}), text: async () => "", headers: new Headers(), req: new Request("http://x"), url: new URL("http://x") });
  const mayOpenToReply = async (u: number) => !!(await q.accessibleAccount(u, A12, ["inbox.reply", "inbox.take_over"])); // the reply endpoint's door

  assert.deepEqual([await mayOpenToReply(cara), await mayOpenToReply(sue), await mayOpenToReply(max), await mayOpenToReply(tom)], [true, true, false, false]); // an Account Manager and a Team Manager are turned away
  await svc.assertMayReply(cara, cara); // the chatter answers her own chat
  await assert.rejects(svc.assertMayReply(sue, cara), /Take this chat over first/); // a Supervisor does not answer someone else's chat
  await assert.rejects(async () => inboxH.takeOverChatHandler(ctx(tom))); // a Team Manager cannot take a chat over either

  await inboxH.takeOverChatHandler(ctx(sue));
  const fan = await db.one<{ assigned_user_id: number; mode: string }>("SELECT assigned_user_id, mode FROM fans WHERE account_id = ? AND fan_id = '5001'", [A12]);
  assert.deepEqual([fan?.assigned_user_id, fan?.mode], [sue, "human"]); // the chat is hers now, and goes to a person
  const log = (await svc.teamActivity(owner))[0]!;
  assert.deepEqual([log.action, log.severity, log.accountId, log.fanId], ["chat.taken_over", "important", A12, "5001"]);
  assert.match(log.detail, /took over Fan 5001 from Cara/);
  await svc.assertMayReply(sue, fan!.assigned_user_id); // now she may answer it
});

test("a chatter hears about and opens media of their own chats only; the owner of everything", async () => {
  const inboxH = await import("../../../src/features/inbox/handlers.ts");
  const A20 = "acct_tttttttttttttttttttttt";
  await q.insertAccount(A20, owner, "a20", "A20", "{}");
  await db.run("INSERT INTO users (email, pw_hash, name, created_at) VALUES ('scope@t.test','x','Scope',1)");
  const u = await id("scope@t.test");
  await svc.joinTeam(u, await svc.teamInvite(owner));
  await svc.approveMember(owner, u, [A20], "Chatter");
  for (const [fan, holder] of [["7001", u], ["7002", null]] as const) {
    await db.run("INSERT INTO fans (account_id, fan_id, name, last_message_at, assigned_user_id, subscribed_at, mode, handoff_reason) VALUES (?, ?, ?, 1000, ?, ?, 'human', 'Tip')", [A20, fan, `Fan ${fan}`, holder, Date.now()]);
    await db.run("INSERT INTO messages (account_id, fan_id, direction, source, text, price, opened, created_at) VALUES (?, ?, 'out', 'human', 'set', 20, true, 1000)", [A20, fan]);
    await svc.recordEvent(owner, null, "fan.escalated", `Fan ${fan}: Custom request`, { accountId: A20, fanId: fan });
  }
  const ctx = (userId: number, url = "http://x/") => ({ user: { id: userId, email: "", name: null }, params: { accountId: A20 }, url: new URL(url) }) as never;
  const heard = async (userId: number) => [...new Set(((await inboxH.notificationsHandler(ctx(userId))) as { fanId: string }[]).map((n) => n.fanId))].sort();
  assert.deepEqual(await heard(u), ["7001"]);
  assert.deepEqual(await heard(owner), ["7001", "7002"]);
  const msg = async (fan: string) => (await db.one<{ id: number }>("SELECT id FROM messages WHERE account_id = ? AND fan_id = ?", [A20, fan]))!.id;
  const scope = async (userId: number, fan: string) => svc.assertOwnChat(userId, await (await import("../../../src/features/inbox/queries.ts")).holderOfMessage(A20, await msg(fan)));
  await scope(u, "7001");
  await scope(owner, "7002");
  await assert.rejects(async () => inboxH.mediaHandler(ctx(u, `http://x/?message=${await msg("7002")}&media=1`)), /Not found/);
});

test("pay: hidden from peers and those below, logged with old and new values, and the log line is private too", async () => {
  await db.run("INSERT INTO users (email, pw_hash, name, created_at) VALUES ('ptm@t.test','x','Ptm',1), ('psu@t.test','x','Psu',1), ('pch@t.test','x','Pch',1)");
  const [tm, su, ch] = [await id("ptm@t.test"), await id("psu@t.test"), await id("pch@t.test")];
  const A21 = "acct_uuuuuuuuuuuuuuuuuuuuuu";
  await q.insertAccount(A21, owner, "a21", "A21", "{}");
  for (const [u, role] of [[tm, "Team Manager"], [su, "Supervisor"], [ch, "Chatter"]] as const) {
    await svc.joinTeam(u, await svc.teamInvite(owner));
    await svc.approveMember(owner, u, [A21], role);
    await svc.patchMember(owner, u, { commissionPct: 10, hourlyRate: 5 });
  }
  const seen = async (viewer: number) => new Map((await svc.hidePay(viewer, owner, await q.membersOf(owner))).map((m) => [m.user_id, m.commission_pct]));
  const asTm = await seen(tm);
  assert.deepEqual([asTm.get(tm), asTm.get(ch), asTm.get(su)], [10, 10, null]);
  assert.equal((await seen(owner)).get(su), 10);

  await svc.patchMember(owner, su, { commissionPct: 15, hourlyRate: 5 });
  const pay = (rows: { action: string; detail: string }[]) => rows.filter((r) => r.action === "member.pay").map((r) => r.detail);
  assert.match(pay(await svc.teamActivity(owner))[0]!, /commission 10% to 15%$/); // the unchanged hourly rate is not listed
  assert.deepEqual(pay(await svc.teamActivity(owner, tm)), []);
});

test("a role change is logged with the permissions added and taken away", async () => {
  const role = await svc.createTeamRole(owner, { name: "Logged", permissions: ["inbox.view"] });
  await svc.updateTeamRole(owner, role.id, { permissions: ["library.use"] });
  assert.equal((await svc.teamActivity(owner))[0]!.detail, "Role Logged: +library.use, -inbox.view");
});
