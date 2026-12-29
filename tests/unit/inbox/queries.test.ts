import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeAppPool, startTestDb } from "../../support/pgserver.ts";

// The real migrations and the real pg driver, against an in-process Postgres.
const pg = await startTestDb();
process.env.DATABASE_URL = pg.url;
process.env.DB_POOL_MAX = "1";
process.env.APP_SECRET ||= "ab".repeat(32);
const { db } = await import("../../../src/lib/db.ts");
const q = await import("../../../src/features/inbox/queries.ts");

after(async () => {
  await closeAppPool();
  await pg.stop();
});

const A = "acct_test1";

test("a message with the same OnlyFans id is stored once; addMessage says whether it was new", async () => {
  await q.upsertFan(A, "1", { username: "one" });
  assert.equal(await q.addMessage(A, "1", "in", "fan", "hello", { ofId: "m1", createdAt: 1000 }), true);
  assert.equal(await q.addMessage(A, "1", "in", "fan", "hello again", { ofId: "m1", createdAt: 2000 }), false);
  assert.equal((await q.recentMessages(A, "1")).length, 1);
  assert.equal((await q.getFan(A, "1"))?.last_message_at, 1000); // BIGINT comes back as a number, not a string
});

test("messages without an OnlyFans id are never treated as duplicates", async () => {
  assert.equal(await q.addMessage(A, "1", "out", "human", "a"), true);
  assert.equal(await q.addMessage(A, "1", "out", "human", "a"), true);
});

test("upsertFan keeps the larger spend and does not overwrite a name with nothing", async () => {
  await q.upsertFan(A, "2", { username: "two", name: "Two", totalSpend: 50 });
  const f = await q.upsertFan(A, "2", { totalSpend: 20 });
  assert.equal(f.total_spend, 50);
  assert.equal(f.name, "Two");
  assert.equal((await q.upsertFan(A, "2", { totalSpend: 90 })).total_spend, 90);
});

test("markEventSeen is true the first time and false for a repeated delivery", async () => {
  assert.equal(await q.markEventSeen(1, "k1", "messages.received"), true);
  assert.equal(await q.markEventSeen(1, "k1", "messages.received"), false);
});

test("listFans: the newest chat is first (as in SuperCreator) and a fan who never wrote goes last (not first)", async () => {
  await q.upsertFan(A, "10", {});
  await q.upsertFan(A, "11", {});
  await q.upsertFan(A, "12", {});
  await q.saveScore(A, "10", 40, "warm");
  await q.saveScore(A, "11", 40, "warm");
  await q.saveScore(A, "12", 40, "warm");
  await q.addMessage(A, "11", "in", "fan", "x", { createdAt: 5000 }); // 11 wrote; 10 and 12 never did
  await q.setFanMode(A, "12", "human", "test");
  const ids = (await q.listFans(A)).map((f) => f.fan_id).filter((id) => ["10", "11", "12"].includes(id));
  assert.equal(ids[0], "11"); // the only one who wrote; the two who never did follow
  assert.deepEqual((await q.listFans(A, { tier: "hot" })).length, 0);
});

test("fanCounts counts as numbers", async () => {
  const c = await q.fanCounts(A);
  assert.equal(typeof c.total, "number");
  assert.equal(c.human, 1);
});

test("row level security is on for every table (closes the public REST API on Supabase)", async () => {
  const off = await db.all<{ relname: string }>("SELECT relname FROM pg_class WHERE relkind = 'r' AND relnamespace = 'public'::regnamespace AND NOT relrowsecurity");
  assert.deepEqual(off.map((r) => r.relname), []);
});

test("purgeOldData removes webhook ids after 30 days; messages are kept however old", async () => {
  const { purgeOldData } = await import("../../../src/features/inbox/service.ts");
  const now = Date.now();
  const day = 24 * 60 * 60 * 1000;
  await db.run("INSERT INTO events (user_id, idempotency_key, event, received_at) VALUES (9, 'old', 'x', ?), (9, 'new', 'x', ?)", [now - 31 * day, now - 29 * day]);
  await q.addMessage(A, "70", "in", "fan", "ancient", { createdAt: now - 400 * day });
  await q.addMessage(A, "70", "in", "fan", "recent", { createdAt: now - 300 * day });
  await purgeOldData(now);
  assert.deepEqual((await db.all<{ idempotency_key: string }>("SELECT idempotency_key FROM events WHERE user_id = 9")).map((r) => r.idempotency_key), ["new"]);
  assert.deepEqual((await q.recentMessages(A, "70")).map((m) => m.text).sort(), ["ancient", "recent"]);
  await q.upsertFan(A, "70", {});
  assert.deepEqual(await q.fanHistory(A, "70"), { history_cursor: null, history_done: false });
  await q.setFanHistory(A, "70", "c9", false);
  assert.deepEqual(await q.fanHistory(A, "70"), { history_cursor: "c9", history_done: false });
});

test("hasCompleteMessage knows which OnlyFans messages are stored completely (a sync skips conversations that are up to date); pending media is not complete", async () => {
  await q.addMessage(A, "80", "in", "fan", "stored", { ofId: "of-known" });
  assert.equal(await q.hasCompleteMessage(A, "of-known"), true);
  assert.equal(await q.hasCompleteMessage(A, "of-unknown"), false);
  assert.equal(await q.hasCompleteMessage("acct_other", "of-known"), false); // per account
  await q.addMessage(A, "80", "in", "fan", "look", { ofId: "of-pending", mediaPending: true }); // the webhook said it has pictures
  assert.equal(await q.hasCompleteMessage(A, "of-pending"), false);
  await q.clearMediaPending(A, ["of-pending"]); // the provider's list was read (it had no media for it)
  assert.equal(await q.hasCompleteMessage(A, "of-pending"), true);
  await q.addMessage(A, "80", "in", "fan", "look", { ofId: "of-pending2", mediaPending: true });
  await q.setMessageMedia(A, "of-pending2", [{ id: "x", type: "photo", locked: false, price: 0, url: "u" }]); // its media arrived
  assert.equal(await q.hasCompleteMessage(A, "of-pending2"), true);
});

test("media is stored with the message, added to an older copy, read back by message id, replaced when the links are refreshed, and only for the right account", async () => {
  const item = { id: "m1", type: "photo", locked: false, price: 0, url: "https://api.ofmapi.com/v1/media/abc" };
  await q.addMessage(A, "90", "in", "fan", "no media yet", { ofId: "of-m1" });
  assert.deepEqual((await q.recentMessages(A, "90"))[0].media, []); // a message without media reads as an empty list
  assert.equal(await q.addMessage(A, "90", "in", "fan", "no media yet", { ofId: "of-m1", media: [item] }), false); // already stored: false, but the media is added
  const row = (await q.recentMessages(A, "90"))[0];
  assert.deepEqual(row.media, [item]);
  assert.deepEqual((await q.getStoredMedia(A, row.id))?.media, [item]);
  assert.equal(await q.getStoredMedia("acct_other", row.id), undefined); // another account cannot read it
  const fresh = { ...item, url: "https://api.ofmapi.com/v1/media/new" };
  await q.setMessageMedia(A, "of-m1", [fresh]);
  assert.deepEqual((await q.getStoredMedia(A, row.id))?.media, [fresh]);
});

test("a fan's photo link is saved, kept when a later update has none, and replaced when a new one comes", async () => {
  await q.upsertFan(A, "91", { avatarUrl: "https://public.onlyfans.com/a.jpg" });
  assert.equal((await q.upsertFan(A, "91", { name: "x" })).avatar_url, "https://public.onlyfans.com/a.jpg");
  assert.equal((await q.upsertFan(A, "91", { avatarUrl: "https://public.onlyfans.com/b.jpg" })).avatar_url, "https://public.onlyfans.com/b.jpg");
});

test("widelySent ranks what reached the most fans and ignores a message sent to fewer than 3", async () => {
  const B = "acct_wide";
  const ppv = [{ id: "1", type: "photo", locked: true, price: 9, url: null }];
  for (const f of ["a", "b", "c", "d"]) { await q.upsertFan(B, f, {}); await q.addMessage(B, f, "out", "human", "big ppv", { media: ppv }); }
  for (const f of ["a", "b", "c"]) await q.addMessage(B, f, "out", "human", "hello all");
  for (const f of ["a", "b"]) await q.addMessage(B, f, "out", "human", "only two");
  const best = await q.widelySent(B, "best");
  assert.deepEqual(best.map((r) => [r.text, r.price, r.fans]), [["big ppv", 9, 4]]);
  assert.deepEqual((await q.widelySent(B, "mass")).map((r) => [r.text, r.fans]), [["big ppv", 4], ["hello all", 3]]);
});

test("herTypicalWords is the median length of her one-to-one replies and ignores a text sent to 3+ fans", async () => {
  const C = "acct_style";
  assert.equal(await q.herTypicalWords(C), null); // too few messages
  for (let i = 0; i < 20; i++) { await q.upsertFan(C, `f${i}`, {}); await q.addMessage(C, `f${i}`, "out", "human", i % 2 ? `yes babe ${i}` : `mm that sounds fun ${i}, tell me more`); }
  for (const f of ["a", "b", "c"]) { await q.upsertFan(C, f, {}); await q.addMessage(C, f, "out", "human", "this is a long mass message sent to many fans at once to skew the length of replies"); }
  const typical = await q.herTypicalWords(C);
  assert.ok(typical !== null && typical >= 3 && typical <= 8); // the mass text (17 words) is not counted
});

test("spendTopPercent ranks a fan among the account's paying fans, and is null for a fan who has not spent", async () => {
  const D = "acct_rank";
  for (const [id, spend] of [["a", 500], ["b", 100], ["c", 50], ["d", 10], ["e", 0]] as const) await q.upsertFan(D, id, { totalSpend: spend });
  assert.equal(await q.spendTopPercent(D, 500), 25); // 1 of 4 paying fans
  assert.equal(await q.spendTopPercent(D, 10), 100);
  assert.equal(await q.spendTopPercent(D, 0), null);
  assert.equal(await q.spendTopPercent("acct_nobody", 5), null); // no paying fans stored: no ranking
});

test("a fan is read again for spend until it was read with the current meaning (SPEND_VERSION)", async () => {
  const E = "acct_ver";
  await q.upsertFan(E, "x", {});
  await q.upsertFan(E, "y", {});
  await q.setFanStats(E, "x", 5, null);
  await db.run("UPDATE fans SET stats_v = 1 WHERE account_id = ? AND fan_id = 'y'", [E]); // read once with the old meaning
  await q.setFanStats(E, "y", 3, null);
  assert.equal((await q.getFan(E, "x"))?.stats_v, q.SPEND_VERSION);
  await db.run("UPDATE fans SET stats_v = 1 WHERE account_id = ? AND fan_id = 'y'", [E]);
  const cq = await import("../../../src/features/creator/queries.ts");
  assert.deepEqual(await cq.fansWithoutStatsOf(E, 1000), ["y"]);
});

test("listFans filters by spend range, subscribed-within days and the chats a person owns", async () => {
  const F = "acct_filters";
  const day = 24 * 60 * 60 * 1000;
  await q.upsertFan(F, "1", { totalSpend: 10 });
  await q.upsertFan(F, "2", { totalSpend: 150 });
  await q.upsertFan(F, "3", { totalSpend: 900 });
  await db.run("UPDATE fans SET subscribed_at = ? WHERE account_id = ? AND fan_id = '1'", [Date.now() - 2 * day, F]);
  await db.run("UPDATE fans SET subscribed_at = ? WHERE account_id = ? AND fan_id = '2'", [Date.now() - 40 * day, F]);
  await q.setFanMode(F, "3", "human", "test");
  await q.upsertRoster(F, [{ id: "9", username: "lurker", name: "Lurker", avatar: null, subscribedAt: Date.now(), expiresAt: null }]); // a subscriber who never wrote: not in the inbox
  const ids = async (f: Parameters<typeof q.listFans>[1]) => (await q.listFans(F, f)).map((x) => x.fan_id).sort();
  assert.deepEqual(await ids({}), ["1", "2", "3"]);
  assert.deepEqual(await ids({ min: 100 }), ["2", "3"]);
  assert.deepEqual(await ids({ min: 100, max: 500 }), ["2"]);
  assert.deepEqual(await ids({ within: 7 }), ["1"]); // fan 3 has no subscribe date read: not matched
  assert.deepEqual(await ids({ within: 90 }), ["1", "2"]);
  assert.deepEqual(await ids({ hideAi: true }), ["3"]);
});

test("listFans sorts newest chat first by default, can sort six ways (newest/oldest chat, top/least spent, newest/oldest fans) with unread first, flags the chats whose last message is his, and a nickname can be set and removed", async () => {
  const S = "acct_sort";
  await q.upsertFan(S, "a", { totalSpend: 10, name: "Zed" });
  await q.upsertFan(S, "b", { totalSpend: 300, name: "Amy" });
  await q.upsertFan(S, "c", { totalSpend: 50, name: "Bob" });
  await q.addMessage(S, "a", "in", "fan", "hi", { ofId: "s1", createdAt: 3000 });
  await q.addMessage(S, "b", "in", "fan", "hello", { ofId: "s2", createdAt: 1000 });
  await q.addMessage(S, "b", "out", "human", "hey you", { ofId: "s3", createdAt: 2000 }); // answered
  await q.addMessage(S, "c", "in", "fan", "yo", { ofId: "s4", createdAt: 2500 });
  await db.run("UPDATE fans SET last_message_at = CASE fan_id WHEN 'a' THEN 3000 WHEN 'b' THEN 2000 ELSE 2500 END WHERE account_id = ?", [S]);
  const ids = async (sort?: "recent" | "oldest" | "spend" | "least" | "newest_fans" | "oldest_fans", unreadFirst = false) => (await q.listFans(S, { sort, unreadFirst })).map((f) => f.fan_id);
  assert.deepEqual(await ids(), ["a", "c", "b"]);
  assert.deepEqual(await ids("spend"), ["b", "c", "a"]);
  assert.deepEqual(await ids("oldest"), ["b", "c", "a"]);
  assert.deepEqual(await ids("least"), ["a", "c", "b"]);
  assert.deepEqual(await ids("recent", true), ["a", "c", "b"]); // b was answered: unread chats first
  await db.run("UPDATE fans SET subscribed_at = CASE fan_id WHEN 'a' THEN 100 WHEN 'b' THEN 300 ELSE 200 END WHERE account_id = ?", [S]);
  assert.deepEqual(await ids("newest_fans"), ["b", "c", "a"]);
  assert.deepEqual(await ids("oldest_fans"), ["a", "c", "b"]);
  assert.deepEqual((await q.listFans(S)).map((f) => [f.fan_id, f.unread]), [["a", true], ["c", true], ["b", false]]);
  await q.setNickname(S, "b", "  Sweet Amy  ");
  assert.equal((await q.getFan(S, "b"))?.nickname, "Sweet Amy");
  await q.setNickname("acct_other", "b", "hacked"); // another account cannot rename him
  assert.equal((await q.getFan(S, "b"))?.nickname, "Sweet Amy");
  await q.setNickname(S, "b", "");
  assert.equal((await q.getFan(S, "b"))?.nickname, null);
});

test("a message keeps its price and whether the fan opened it; a message stored before is updated, and an opened one never goes back to unopened", async () => {
  const P = "acct_price";
  await q.upsertFan(P, "1", {});
  assert.equal(await q.addMessage(P, "1", "out", "human", "new set", { ofId: "p1", createdAt: 1000, price: 25, opened: false }), true);
  assert.equal(await q.addMessage(P, "1", "out", "human", "older set", { ofId: "p2", createdAt: 2000 }), true); // stored with no price, as before this existed
  const get = async (ofId: string) => (await q.recentMessages(P, "1")).find((m) => m.of_id === ofId)!;
  assert.deepEqual([(await get("p1")).price, (await get("p1")).opened], [25, false]);
  assert.deepEqual([(await get("p2")).price, (await get("p2")).opened], [null, false]);
  assert.equal(await q.addMessage(P, "1", "out", "human", "new set", { ofId: "p1", price: 25, opened: true }), false); // read again: he opened it
  assert.equal(await q.addMessage(P, "1", "out", "human", "older set", { ofId: "p2", price: 12, opened: true }), false); // the older one gets its price
  assert.deepEqual([(await get("p1")).price, (await get("p1")).opened], [25, true]);
  assert.deepEqual([(await get("p2")).price, (await get("p2")).opened], [12, true]);
  await q.addMessage(P, "1", "out", "human", "new set", { ofId: "p1", price: 25, opened: false }); // a later read that says unopened does not undo it
  assert.equal((await get("p1")).opened, true);
});

test("a chat reminder is stored on the fan and can be cleared", async () => {
  await q.upsertFan(A, "95", {});
  const at = Date.now() + 600_000;
  await q.setReminder(A, "95", at);
  assert.equal((await q.getFan(A, "95"))!.remind_at, at);
  await q.setReminder(A, "95", null);
  assert.equal((await q.getFan(A, "95"))!.remind_at, null);
});

test("the bell lists paid PPVs, tips, new subscribers and chats a person took over, newest first", async () => {
  const { notificationsOf } = await import("../../../src/features/inbox/service.ts");
  const N = "acct_bell";
  const now = Date.now();
  await q.upsertFan(N, "n1", { name: "Mike" });
  await db.run("UPDATE fans SET subscribed_at = ? WHERE account_id = ? AND fan_id = 'n1'", [now - 1000, N]);
  await q.addMessage(N, "n1", "out", "human", "unlock me", { ofId: "b1", createdAt: now - 500, price: 25, opened: true });
  await q.addMessage(N, "n1", "out", "human", "not bought", { ofId: "b2", createdAt: now - 400, price: 40, opened: false });
  await q.addMessage(N, "n1", "in", "fan", "[tip] thanks babe $10", { ofId: "b3", createdAt: now - 300 });
  await q.upsertFan(N, "n2", { name: "Ivy" }); // another creator: she sent a priced message
  await q.addMessage(N, "n2", "in", "fan", "my new video", { ofId: "b4", createdAt: now - 900, price: 15 });
  const owner = (await db.one<{ id: number }>("INSERT INTO users (email, pw_hash, created_at) VALUES ('bell@t.test', 'x', 1) RETURNING id"))!.id;
  const log = (fan: string, action: string, detail: string, at: number) => db.run("INSERT INTO team_activity (owner_id, action, detail, created_at, account_id, fan_id) VALUES (?, ?, ?, ?, ?, ?)", [owner, action, detail, at, N, fan]);
  await log("n1", "fan.warned", "Mike: Fan brought up Meeting in real life", now - 200);
  await log("n1", "fan.escalated", "Mike: Targeting: time waster (25 messages since the last purchase, limit 25)", now - 100);
  await log("n1", "jazz.off", "turned Jazz off for Mike", now - 50);
  await log("n1", "jazz.on", "turned Jazz on for Mike", now - 40);
  await log("n2", "fan.escalated", "Ivy: Fan is spamming", now - 10);
  const list = await notificationsOf(N);
  assert.equal(list.shift()!.title, "Someone turned Jazz on for Mike");
  assert.deepEqual(list.map((x) => x.kind), ["escalation", "escalation", "escalation", "tip", "sale", "subscriber"]);
  assert.deepEqual([list[0].title, list[1].title, list[1].line, list[2].title, list[2].line, list[3].title, list[4].title], ["Someone turned Jazz off for Mike", "Jazz escalated the chat with Mike", "Fan is a time-waster", "Jazz warned Mike off a restricted topic - warning 1 of 1", "Fan brought up Meeting in real life", "$10 Tip", "$25 Sale"]); // the unbought $40 PPV is not a sale
});

test("nextUnreadChat: the chat with the fewest stored messages first; a read one and a recent failure are left out", async () => {
  const B = "acct_order";
  for (const [id, n] of [["10", 5], ["11", 2], ["12", 0], ["13", 1], ["14", 3]] as const) {
    await q.upsertFan(B, id, { username: `f${id}` });
    for (let i = 0; i < n; i++) await q.addMessage(B, id, "in", "fan", "x", { ofId: `${id}-${i}`, createdAt: i });
  }
  await q.setFanHistory(B, "13", null, true); // read to its first message
  const order: string[] = [];
  for (;;) {
    const next = await q.nextUnreadChat(B, Date.now() - 600_000);
    if (!next) break;
    order.push(next.fan_id);
    await q.markHistoryTried(B, next.fan_id); // a failed visit puts the chat aside
  }
  assert.deepEqual(order, ["12", "11", "14", "10"]);
});

test("the inbox search runs over every chat (username, name or nickname), not only the first 500", async () => {
  const S = "acct_search";
  for (let i = 0; i < 520; i++) await q.upsertFan(S, `s${i}`, { username: `fan${i}`, name: `Person ${i}` });
  await q.upsertFan(S, "target", { username: "glenn773", name: "Glenn" });
  await db.run("UPDATE fans SET last_message_at = 1 WHERE account_id = ? AND fan_id = 'target'", [S]); // the oldest chat: past the first 500 of the list
  await db.run("UPDATE fans SET last_message_at = 1000 WHERE account_id = ? AND fan_id LIKE 's%'", [S]); // 520 newer chats
  assert.equal((await q.listFans(S, {})).some((f) => f.fan_id === "target"), false); // not on the plain list: it holds 500
  assert.deepEqual((await q.listFans(S, { q: "glenn" })).map((f) => f.fan_id), ["target"]);
  await db.run("UPDATE fans SET nickname = 'Big G' WHERE account_id = ? AND fan_id = 'target'", [S]);
  assert.deepEqual((await q.listFans(S, { q: "big g" })).map((f) => f.fan_id), ["target"]);
  assert.equal((await q.listFans(S, { q: "nobody" })).length, 0);
});

test("who is writing to a chat: the others in the last 12 seconds, never yourself, and a person is counted once", async () => {
  await db.run("INSERT INTO users (email, pw_hash, name, created_at) VALUES ('w1@t.test','x','Wanda',1), ('w2@t.test','x',NULL,1)");
  const [wanda, wes] = (await db.all<{ id: number }>("SELECT id FROM users WHERE email IN ('w1@t.test','w2@t.test') ORDER BY email")).map((r) => r.id) as [number, number];
  const now = 1_000_000_000;
  assert.deepEqual(await q.touchWriting(A, "1", wanda, now), []); // alone
  assert.deepEqual(await q.touchWriting(A, "1", wes, now + 3000), ["Wanda"]); // she is writing; he is told, using her name
  assert.deepEqual(await q.touchWriting(A, "1", wanda, now + 5000), ["w2@t.test"]); // no name: the email
  assert.deepEqual(await q.touchWriting(A, "1", wes, now + 20_000), []); // Wanda has not written for 15 s
  assert.deepEqual(await q.touchWriting(A, "2", wes, now + 20_000), []); // another chat
  await q.deleteOldPresence(now + 30_000);
  assert.equal((await db.one<{ n: number }>("SELECT COUNT(*)::int AS n FROM chat_presence"))!.n, 0);
});

test("the inbox tabs: needs reply, escalated, hot and cooling; mass messages do not keep a chat warm, and the counts follow the filters", async () => {
  const T = "acct_tabs";
  const hour = 60 * 60 * 1000;
  const now = Date.now();
  let n = 0;
  const say = (fan: string, dir: "in" | "out", text: string, hoursAgo: number, source = dir === "in" ? "fan" : "human") => q.addMessage(T, fan, dir, source, text, { ofId: `t${n++}`, createdAt: now - hoursAgo * hour });
  for (const [id, spend] of [["hot", 200], ["cheap", 199], ["quiet", 500], ["edge", 0], ["answered", 0], ["bumped", 0], ["new", 0]] as const) await q.upsertFan(T, id, { totalSpend: spend });
  await say("hot", "in", "hi", 1);
  await say("cheap", "in", "hi", 1);
  await say("quiet", "in", "bye", 169); // 7 days and an hour
  await say("edge", "in", "bye", 167); // an hour short of 7 days
  await say("answered", "in", "hey", 300); await say("answered", "out", "miss you", 2); // a reply of ours keeps it warm
  await say("bumped", "in", "hey", 300); await say("bumped", "out", "you around?", 2, "assistant");
  await say("new", "out", "mass text", 3); // his chat began with it
  for (const id of ["quiet", "hot"]) await say(id, "out", "mass text", 3); // the same text to 3 fans
  await say("hot", "in", "still here", 0);
  await q.setFanMode(T, "quiet", "human", "test");
  const ids = async (tab: (typeof q.INBOX_TABS)[number]) => (await q.listFans(T, { tab })).map((f) => f.fan_id).sort();
  assert.deepEqual(await ids("hot"), ["hot"]);
  assert.deepEqual(await ids("cooling"), ["quiet"]);
  assert.deepEqual(await ids("escalated"), ["quiet"]); // both labels at once, as in SuperCreator
  assert.deepEqual(await ids("reply"), ["cheap", "edge", "hot"]);
  assert.deepEqual(await q.tabCounts(T), { reply: 3, escalated: 1, hot: 1, cooling: 1 });
  assert.deepEqual(await q.tabCounts(T, { max: 100 }), { reply: 1, escalated: 0, hot: 0, cooling: 0 });
  assert.equal(await q.isCooling(T, "quiet"), true);
  assert.equal(await q.isCooling(T, "answered"), false);
});
