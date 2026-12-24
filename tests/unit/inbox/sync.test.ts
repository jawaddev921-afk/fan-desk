import assert from "node:assert/strict";
import { after, test } from "node:test";
import { startFakeOfmapi } from "../../support/fakeofmapi.ts";
import { closeAppPool, startTestDb } from "../../support/pgserver.ts";

// 12 conversations, newest first (their age in days: the import reads all of them, old ones too). The fake serves 3 per inbox page.
const AGES = [1, 3, 10, 40, 80, 100, 120, 200, 300, 400, 500, 600];
const pg = await startTestDb();
const fake = await startFakeOfmapi(AGES);
process.env.DATABASE_URL = pg.url;
process.env.DB_POOL_MAX = "1";
process.env.APP_SECRET ||= "ab".repeat(32);
process.env.OFMAPI_BASE_URL = fake.base;
const { db } = await import("../../../src/lib/db.ts");
const { encrypt } = await import("../../../src/lib/crypto.ts");
const { bus } = await import("../../../src/lib/events.ts");
const users = await import("../../../src/features/auth/queries.ts");
const accounts = await import("../../../src/features/accounts/queries.ts");
const inbox = await import("../../../src/features/inbox/service.ts");
const handlers = await import("../../../src/features/inbox/handlers.ts");

after(async () => {
  await fake.stop();
  await closeAppPool();
  await pg.stop();
});

const user = await users.insertUser("sync@example.com", "x");
await accounts.insertConnection(user.id, { keyEnc: encrypt("ofmapi_test_key_000000000000"), last4: "0000", teamName: null, teamSlug: null, credits: null, webhookToken: "t".repeat(24), webhookSecretEnc: encrypt("s") });
const ACCT = "acct_sync1";
await accounts.insertAccount(ACCT, user.id, "lexi", "Lexi", "{}"); // a new account starts as 'running'

const state = async () => (await accounts.getAccount(ACCT))!;
const counts = async () => ({
  fans: (await db.one<{ n: number }>("SELECT COUNT(*) AS n FROM fans WHERE account_id = ?", [ACCT]))!.n,
  messages: (await db.one<{ n: number }>("SELECT COUNT(*) AS n FROM messages WHERE account_id = ?", [ACCT]))!.n,
});

test("a new account imports every conversation by itself, to the last inbox page", async () => {
  assert.equal((await state()).sync_status, "running");
  await inbox.runSyncSteps();
  const a = await state();
  assert.deepEqual([a.sync_status, a.sync_chats, a.sync_messages], ["done", 12, 24]); // all 12 conversations, 2 messages each
  assert.deepEqual(await counts(), { fans: 12, messages: 24 });
  assert.equal(fake.stats.inbox, 4); // pages: [1,3,10] [40,80,100] [120,200,300] [400,500,600] -> the last page ends it
  assert.equal(fake.stats.conversation, 12);
  assert.equal((await db.one<{ n: number }>("SELECT COUNT(*) AS n FROM fans WHERE account_id = ? AND history_done", [ACCT]))!.n, 12); // each chat was read to its first message
  assert.equal(a.sync_lease_until, null);
});

test("running it again skips every conversation whose latest message is already stored", async () => {
  assert.equal(await accounts.startAccountSync(ACCT), true); // 'Sync now'
  fake.stats.conversation = 0;
  await inbox.runSyncSteps();
  assert.equal(fake.stats.conversation, 0); // nothing new: not one conversation was read again
  assert.deepEqual(await counts(), { fans: 12, messages: 24 });
  assert.equal((await state()).sync_status, "done");
});

test("a sync that is already running is not started twice", async () => {
  await accounts.startAccountSync(ACCT);
  assert.equal(await accounts.startAccountSync(ACCT), false);
  await inbox.runSyncSteps();
});

test("it continues from the saved cursor, not from the start", async () => {
  await db.run("DELETE FROM messages WHERE account_id = ?", [ACCT]);
  await db.run("DELETE FROM fans WHERE account_id = ?", [ACCT]);
  await accounts.startAccountSync(ACCT);
  await db.run("UPDATE accounts SET sync_cursor = '3' WHERE account_id = ?", [ACCT]); // as if a step had stopped after the first page
  await inbox.runSyncSteps();
  assert.deepEqual(await counts(), { fans: 9, messages: 18 }); // only the conversations after the cursor (the first page of 3 is not read)
});

test("a failed step keeps the import running, remembers why, and nobody else takes it until the retry time", async () => {
  await db.run("UPDATE accounts SET sync_status = 'done' WHERE account_id = ?", [ACCT]);
  await accounts.startAccountSync(ACCT);
  fake.stats.failInboxOnce = true;
  await inbox.runSyncSteps();
  const a = await state();
  assert.equal(a.sync_status, "running");
  assert.match(a.sync_error ?? "", /OFMAPI error/);
  assert.ok((a.sync_lease_until ?? 0) > Date.now());
  await inbox.runSyncSteps(); // still within the retry delay: nothing happens
  assert.equal((await state()).sync_status, "running");
  await db.run("UPDATE accounts SET sync_lease_until = ? WHERE account_id = ?", [Date.now() - 1, ACCT]); // the retry time came
  await inbox.runSyncSteps();
  const b = await state();
  assert.deepEqual([b.sync_status, b.sync_error], ["done", null]);
});

test("a rate limit (429) on a conversation stops the step to be retried later, it does not lose the import", async () => {
  await db.run("DELETE FROM messages WHERE account_id = ?", [ACCT]);
  await accounts.startAccountSync(ACCT);
  fake.stats.rateLimitConversation = true;
  await inbox.runSyncSteps();
  const a = await state();
  assert.equal(a.sync_status, "running");
  assert.match(a.sync_error ?? "", /slow down/);
  assert.ok(a.import_paused_until! > Date.now(), "OnlyFans said too many requests: the import is paused (10 minutes the first time)");
  assert.match(a.import_pause_reason ?? "", /too many requests/);
  await inbox.runSyncSteps(); // paused: nobody takes it, nothing is asked of OnlyFans
  fake.stats.rateLimitConversation = false;
  await accounts.resumeImport(ACCT); // the owner resumes it (or the pause ends by itself)
});

const mediaOf = async (messageOfId: number) => {
  const row = await db.one<{ id: number; media: { id: string; url: string | null; width?: number; height?: number }[] }>("SELECT id, media FROM messages WHERE account_id = ? AND of_id = ?", [ACCT, String(messageOfId)]);
  return row!;
};

test("a media file is fetched by message and media id; when its link has gone stale the conversation is read again once and the file still arrives", async () => {
  await db.run("DELETE FROM messages WHERE account_id = ?", [ACCT]);
  await db.run("UPDATE accounts SET sync_status = 'done' WHERE account_id = ?", [ACCT]);
  await accounts.startAccountSync(ACCT);
  await inbox.runSyncSteps();
  const account = (await accounts.getAccount(ACCT))!;
  const msg = await mediaOf(1000 * 10 + 1); // the latest message of the newest conversation
  const photo = msg.media.find((x) => x.id === "1000-photo")!;
  assert.ok(photo.url);

  const ok = await inbox.fetchMedia(account, msg.id, "1000-photo");
  assert.equal(ok?.status, 200); // a link that works is just downloaded
  await ok?.arrayBuffer();

  fake.expireLinks(); // OnlyFans' signed links stop working
  const before = fake.stats.conversation;
  const results = await Promise.all(Array.from({ length: 5 }, () => inbox.fetchMedia(account, msg.id, "1000-photo")));
  assert.ok(results.every((r) => r?.status === 200)); // five images of one chat all fail at once, and all five arrive
  assert.equal(fake.stats.conversation - before, 1); // ...after ONE refresh of that conversation
  assert.notEqual((await mediaOf(msg.id === 0 ? 0 : 1000 * 10 + 1)).media.find((x) => x.id === "1000-photo")!.url, photo.url); // the stored link was replaced
});

test("right after a refresh a dead link does not make the server read the chat again (cooldown); after the minute it does", async () => {
  const account = (await accounts.getAccount(ACCT))!;
  const msg = await mediaOf(1000 * 10 + 1);
  fake.expireLinks(); // the previous test refreshed this chat a moment ago
  const before = fake.stats.conversation;
  assert.equal(await inbox.fetchMedia(account, msg.id, "1000-photo"), null); // a clean "not available", not an error
  assert.equal(fake.stats.conversation - before, 0); // and the chat was not read again

  const refreshes = (globalThis as unknown as { __fanDesk: Map<string, Map<string, { at: number }>> }).__fanDesk.get("chat-refreshes")!;
  for (const entry of refreshes.values()) entry.at -= 2 * 60_000; // two minutes later
  const later = await inbox.fetchMedia(account, msg.id, "1000-photo");
  assert.equal(later?.status, 200);
  assert.equal(fake.stats.conversation - before, 1);
});

test("another creator's photo leaves the server only as a blur, his video and a file that cannot be blurred not at all", async () => {
  const account = (await accounts.getAccount(ACCT))!;
  const media = [{ id: "p1", type: "photo", locked: false, price: 0, url: `${process.env.OFMAPI_BASE_URL}/vsvg/3` }, { id: "v1", type: "video", locked: false, price: 0, url: `${process.env.OFMAPI_BASE_URL}/vsvg/4` }, { id: "bad", type: "photo", locked: false, price: 0, url: `${process.env.OFMAPI_BASE_URL}/accounts` }];
  const add = async (price: number | null) => (await db.one<{ id: number }>("INSERT INTO messages (account_id, fan_id, direction, source, text, created_at, media, price) VALUES (?, '1000', 'in', 'fan', 'look', 1, ?::jsonb, ?) RETURNING id", [ACCT, JSON.stringify(media), price]))!.id;
  const id = await add(null);
  const type = async (m: string) => (await inbox.fetchMedia(account, id, m))?.headers.get("content-type") ?? null;
  assert.equal(await type("p1"), "image/svg+xml"); // an ordinary fan: the file as it is
  await add(15); // he sends a paid message: only creators can
  assert.deepEqual([await type("p1"), await type("v1"), await type("bad")], ["image/jpeg", null, null]);
  await db.run("DELETE FROM messages WHERE account_id = ? AND fan_id = '1000' AND text = 'look'", [ACCT]);
});

test("a video goes out in parts of 2 MB at most, also when the browser asks for all of it; without a range it is the whole file", async () => {
  const account = (await accounts.getAccount(ACCT))!;
  const media = [{ id: "clip", type: "video", locked: false, price: 0, url: `${process.env.OFMAPI_BASE_URL}/clip` }];
  const id = (await db.one<{ id: number }>("INSERT INTO messages (account_id, fan_id, direction, source, text, created_at, media) VALUES (?, '1000', 'out', 'human', 'clip', 1, ?::jsonb) RETURNING id", [ACCT, JSON.stringify(media)]))!.id;
  const MB = 1024 * 1024;
  const get = async (range?: string) => { const r = (await inbox.fetchMedia(account, id, "clip", range))!; return [r.status, r.headers.get("content-range"), (await r.arrayBuffer()).byteLength]; };
  assert.deepEqual(await get("bytes=0-"), [206, `bytes 0-${2 * MB - 1}/${5 * MB}`, 2 * MB]);
  assert.deepEqual(await get("bytes=100-199"), [206, `bytes 100-199/${5 * MB}`, 100]);
  assert.deepEqual(await get(`bytes=${4 * MB}-`), [206, `bytes ${4 * MB}-${5 * MB - 1}/${5 * MB}`, MB]);
  assert.deepEqual(await get(), [200, null, 5 * MB]);
  await db.run("DELETE FROM messages WHERE id = ?", [id]);
});

test("with a worker address the site only answers with a signed link; the worker sends the file for that link and refuses a changed or an old one", async () => {
  const media = [{ id: "clip", type: "video", locked: false, price: 0, url: `${process.env.OFMAPI_BASE_URL}/clip` }];
  const id = (await db.one<{ id: number }>("INSERT INTO messages (account_id, fan_id, direction, source, text, created_at, media) VALUES (?, '1000', 'out', 'human', 'clip', 1, ?::jsonb) RETURNING id", [ACCT, JSON.stringify(media)]))!.id;
  const owner = (await accounts.getAccount(ACCT))!.user_id;
  const ask = (extra = "") => handlers.mediaHandler({ req: new Request("http://site/"), url: new URL(`http://site/?message=${id}&media=clip${extra}`), params: { accountId: ACCT }, user: { id: owner } } as any) as Promise<Response>;
  assert.equal((await ask()).status, 200); // no worker: the site sends it
  process.env.MEDIA_URL = "https://worker.example";
  try {
    const link = await ask();
    assert.equal(link.status, 302);
    const url = new URL(link.headers.get("location")!);
    assert.equal(url.origin, "https://worker.example");
    const part = await handlers.serveSignedFile(url, "bytes=0-99");
    assert.deepEqual([part.status, (await part.arrayBuffer()).byteLength], [206, 100]);
    await assert.rejects(handlers.serveSignedFile(new URL(url.href.replace(`message=${id}`, `message=${id + 1}`)), null), /not valid/);
    await assert.rejects(handlers.serveSignedFile(new URL(url.href.replace(/&sig=.*/, "")), null), /not valid/);
    const now = Date.now;
    Date.now = () => now() + 25 * 60 * 60_000;
    try { await assert.rejects(handlers.serveSignedFile(url, null), /not valid/); } finally { Date.now = now; }
    assert.equal((await ask("&retry=1")).status, 200); // the worker failed: the site sends it
  } finally {
    delete process.env.MEDIA_URL;
    await db.run("DELETE FROM messages WHERE id = ?", [id]);
  }
});

test("locked media, unknown media and another account's message give nothing", async () => {
  const account = (await accounts.getAccount(ACCT))!;
  const msg = await mediaOf(1000 * 10 + 1);
  assert.equal(await inbox.fetchMedia(account, msg.id, "1000-locked"), null); // paid: no link to fetch
  assert.equal(await inbox.fetchMedia(account, msg.id, "nope"), null);
  assert.equal(await inbox.fetchMedia({ ...account, account_id: "acct_other" }, msg.id, "1000-photo"), null);
});

test("opening a chat reads it again: the message that arrived since the import appears, the media links are replaced and keep their size; asking again at once does nothing", async () => {
  const account = (await accounts.getAccount(ACCT))!;
  const stored = async () => (await db.one<{ n: number }>("SELECT COUNT(*) AS n FROM messages WHERE account_id = ? AND fan_id = '1001'", [ACCT]))!.n;
  const before = await stored();
  const oldUrl = (await mediaOf(1001 * 10 + 1)).media.find((x) => x.id === "1001-photo")!.url;
  fake.addLatest(1001, "are you there?");
  fake.expireLinks();
  const calls = fake.stats.conversation;

  const first = await inbox.refreshConversation(account, "1001");
  assert.deepEqual(first, { imported: 1, skipped: false });
  assert.equal(await stored(), before + 1);
  const photo = (await mediaOf(1001 * 10 + 1)).media.find((x) => x.id === "1001-photo")!;
  assert.notEqual(photo.url, oldUrl); // fresh link
  assert.deepEqual([photo.width, photo.height], [800, 600]); // the page can reserve the space before the file arrives

  const again = await inbox.refreshConversation(account, "1001");
  assert.deepEqual(again, { imported: 0, skipped: true });
  assert.equal(fake.stats.conversation - calls, 1); // the second ask cost no call
});

test("before Jazz answers only the missing messages are stored: one call, and what we have is left as it is", async () => {
  const account = (await accounts.getAccount(ACCT))!;
  const url = async () => (await mediaOf(1001 * 10 + 1)).media.find((x) => x.id === "1001-photo")!.url;
  const old = await url();
  fake.addLatest(1001, "still there?");
  fake.expireLinks();
  const calls = fake.stats.conversation;
  assert.deepEqual(await inbox.refreshConversation(account, "1001", { onlyNew: true }), { imported: 1, skipped: false });
  assert.equal(fake.stats.conversation - calls, 1);
  assert.equal(await url(), old); // the known messages were not saved again
});

test("many people asking for the same chat at once (the page, the AI, five broken images) cause one read", async () => {
  const account = (await accounts.getAccount(ACCT))!;
  const refreshes = (globalThis as unknown as { __fanDesk: Map<string, Map<string, { at: number }>> }).__fanDesk.get("chat-refreshes")!;
  for (const entry of refreshes.values()) entry.at -= 5 * 60_000; // the cooldown is over
  const calls = fake.stats.conversation;
  const results = await Promise.all(Array.from({ length: 6 }, () => inbox.refreshConversation(account, "1002")));
  assert.equal(fake.stats.conversation - calls, 1);
  assert.ok(results.every((r) => r.skipped === false));
});

test("a chat we do not know, or a failing provider, gives zero and never throws", async () => {
  const account = (await accounts.getAccount(ACCT))!;
  assert.deepEqual(await inbox.refreshConversation(account, "424242"), { imported: 0, skipped: false }); // no such fan
  const refreshes = (globalThis as unknown as { __fanDesk: Map<string, Map<string, { at: number }>> }).__fanDesk.get("chat-refreshes")!;
  for (const entry of refreshes.values()) entry.at -= 5 * 60_000;
  fake.stats.rateLimitConversation = true; // the provider answers 429
  assert.deepEqual(await inbox.refreshConversation(account, "1003"), { imported: 0, skipped: false });
  fake.stats.rateLimitConversation = false;
});

test("a dropped connection is tried once more, and a second drop is a clean null (the page retries), not an error", async () => {
  const account = (await accounts.getAccount(ACCT))!;
  const msg = await mediaOf(1000 * 10 + 1);
  fake.stats.dropNextDownloads = 1;
  assert.equal((await inbox.fetchMedia(account, msg.id, "1000-photo"))?.status, 200); // the second try worked
  fake.stats.dropNextDownloads = 2;
  assert.equal(await inbox.fetchMedia(account, msg.id, "1000-photo"), null); // both tries dropped: "not available", the call does not throw
});

test("a fan's photo is served as it is, also when his tip carries a price; one that asks for money is another creator", async () => {
  const account = (await accounts.getAccount(ACCT))!;
  const msg = await mediaOf(1000 * 10 + 1);
  const add = (text: string) => db.run("INSERT INTO messages (account_id, fan_id, direction, source, text, created_at, price) VALUES (?, '1000', 'in', 'fan', ?, 1, 20)", [ACCT, text]);
  await add("[tip] for you");
  assert.equal((await inbox.fetchMedia(account, msg.id, "1000-photo"))?.status, 200);
  await add("my new video, unlock it"); // only a creator can ask for money
  assert.equal(await inbox.fetchMedia(account, msg.id, "1000-photo"), null); // this test file is no real picture, so it cannot be blurred: nothing, never the original
  await db.run("DELETE FROM messages WHERE account_id = ? AND fan_id = '1000' AND price = 20", [ACCT]);
});

test("a chat that asks for many pictures at once never opens more than four connections to the provider", async () => {
  const account = (await accounts.getAccount(ACCT))!;
  const msg = await mediaOf(1000 * 10 + 1);
  fake.stats.maxInFlight = 0;
  fake.stats.downloadDelayMs = 40;
  const results = await Promise.all(Array.from({ length: 14 }, () => inbox.fetchMedia(account, msg.id, "1000-photo")));
  fake.stats.downloadDelayMs = 0;
  assert.ok(results.every((r) => r?.status === 200)); // all fourteen arrive...
  assert.ok(fake.stats.maxInFlight <= 4, `at most 4 at a time, saw ${fake.stats.maxInFlight}`); // ...four at a time
});

test("a dead link of an OLD message, pushed deep into the chat by newer ones, is found and refreshed instead of staying broken", async () => {
  const account = (await accounts.getAccount(ACCT))!;
  const msg = await mediaOf(1004 * 10 + 1); // the latest message of chat 1004 as it was imported
  fake.stats.messagePageSize = 2;
  for (let i = 0; i < 8; i++) fake.addLatest(1004, `newer ${i}`); // now it is on page 5 of 5: the normal read (3 pages) cannot reach it
  fake.expireLinks();
  const before = fake.stats.conversation;
  const res = await inbox.fetchMedia(account, msg.id, "1004-photo");
  fake.stats.messagePageSize = 100;
  assert.equal(res?.status, 200); // it was looked for page by page until found, and the fresh link worked
  assert.ok(fake.stats.conversation - before >= 5, "the search went down to the page that holds the message");
});

test("a message the sender removed is marked as gone after one full read of the chat, and nobody asks the provider again; other messages are untouched", async () => {
  const account = (await accounts.getAccount(ACCT))!;
  const msg = await mediaOf(1003 * 10 + 1);
  const other = await mediaOf(1002 * 10 + 1);
  fake.removeMessage(1003 * 10 + 1); // the provider no longer lists it
  fake.expireLinks();
  assert.equal(await inbox.fetchMedia(account, msg.id, "1003-photo"), null); // not found anywhere in the chat
  const stored = (await mediaOf(1003 * 10 + 1)).media as { id: string; gone?: boolean; url: string | null }[];
  assert.ok(stored.every((x) => x.gone === true && x.url === null));
  const before = fake.stats.conversation;
  const downloads = fake.stats.downloads;
  assert.equal(await inbox.fetchMedia(account, msg.id, "1003-photo"), null); // asked again: answered at once
  assert.deepEqual([fake.stats.conversation - before, fake.stats.downloads - downloads], [0, 0]);
  assert.ok((await mediaOf(1002 * 10 + 1)).media.every((x) => (x as { gone?: boolean }).gone !== true)); // a message that is still there is not marked
  void other;
});

const pollDue = () => db.run("UPDATE accounts SET poll_at = NULL WHERE account_id = ?", [ACCT]); // make the account due now

test("a poll with nothing new costs one call: the newest inbox page, no conversation read", async () => {
  await db.run("UPDATE accounts SET sync_status = 'done' WHERE account_id = ?", [ACCT]);
  await pollDue();
  await inbox.runInboxPolls(); // brings the stored data up to date with everything that happened in the earlier tests
  await pollDue();
  const i = fake.stats.inbox;
  const c = fake.stats.conversation;
  await inbox.runInboxPolls();
  assert.deepEqual([fake.stats.inbox - i, fake.stats.conversation - c], [1, 0]);
  await inbox.runInboxPolls(); // not due again for a minute: nothing at all
  assert.equal(fake.stats.inbox - i, 1);
});

test("a message that arrives later is found by the poll, with its picture, without any button", async () => {
  const id = fake.addLatest(1000, "new photo for you", { photo: true });
  await pollDue();
  const c = fake.stats.conversation;
  await inbox.runInboxPolls();
  const row = await db.one<{ text: string; media: { type: string; url: string | null }[] }>("SELECT text, media FROM messages WHERE account_id = ? AND of_id = ?", [ACCT, String(id)]);
  assert.equal(row?.text, "new photo for you");
  assert.equal(row?.media?.[0]?.type, "photo");
  assert.ok(row?.media?.[0]?.url); // the picture is there at once
  assert.equal(fake.stats.conversation - c, 1); // only the chat that changed was read
});

test("a webhook about a message with pictures asks for a poll at once, and the poll fetches the pictures the webhook did not carry", async () => {
  const id = fake.addLatest(1001, "look at this", { photo: true });
  await inbox.handleWebhook(user.id, { event: "messages.received", event_id: "evt-pic-1", account_id: ACCT, payload: { from_user_id: 1001, message: { id, text: "<p>look at this</p>", media_count: 1, user: { id: 1001, username: "fan1001", name: "Fan 1001" }, created_at: new Date().toISOString() } } }, undefined);
  const afterHook = await db.one<{ media: unknown; media_pending: boolean }>("SELECT media, media_pending FROM messages WHERE account_id = ? AND of_id = ?", [ACCT, String(id)]);
  assert.deepEqual([afterHook?.media, afterHook?.media_pending], [null, true]); // the words are there at once, the pictures are on their way
  assert.equal((await state()).poll_at, 0); // the poll was asked for right away, not in a minute

  await inbox.runInboxPolls();
  const after = await db.one<{ media: { type: string }[]; media_pending: boolean }>("SELECT media, media_pending FROM messages WHERE account_id = ? AND of_id = ?", [ACCT, String(id)]);
  assert.deepEqual([after?.media?.[0]?.type, after?.media_pending], ["photo", false]);
});

test("accounts whose first import has not finished (or that are not connected) are not polled", async () => {
  await db.run("UPDATE accounts SET sync_status = 'running' WHERE account_id = ?", [ACCT]);
  await pollDue();
  const i = fake.stats.inbox;
  await inbox.runInboxPolls();
  assert.equal(fake.stats.inbox, i);
  await db.run("UPDATE accounts SET sync_status = 'done' WHERE account_id = ?", [ACCT]);
});

test("removing the key deletes the fans and messages of the account", async () => {
  inbox.startInbox();
  assert.ok((await counts()).fans > 0);
  await bus.emit("connection:removed", [ACCT]);
  assert.deepEqual(await counts(), { fans: 0, messages: 0 });
  await accounts.deleteAccountsOfUser(user.id);
  assert.equal(await accounts.getAccount(ACCT), undefined);
});

test("resuming a paused import starts it again: a pause leaves it 'failed', which nothing restarts by itself", async () => {
  const id = "acct_resume1";
  await accounts.insertAccount(id, user.id, "resume", "Resume", "{}");
  const get = async () => (await accounts.getAccount(id))!;
  await inbox.setImportPaused(await get(), true);
  await accounts.recordSyncError(id, "OFMAPI error: Paused by you.", null); // what the step records when it meets the pause
  assert.equal((await get()).sync_status, "failed");
  await inbox.setImportPaused(await get(), false);
  const a = await get();
  assert.deepEqual([a.sync_status, a.sync_error, a.import_paused_until], ["running", null, null]);
});
