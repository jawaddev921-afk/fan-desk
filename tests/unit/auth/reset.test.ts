import assert from "node:assert/strict";
import { after, test } from "node:test";
import { startFakeResend, codeOf } from "../../support/fakeresend.ts";
import { closeAppPool, startTestDb } from "../../support/pgserver.ts";

const pg = await startTestDb();
const mail = await startFakeResend();
process.env.DATABASE_URL = pg.url;
process.env.DB_POOL_MAX = "1";
process.env.APP_SECRET ||= "ab".repeat(32);
process.env.RESEND_API_KEY = "re_test_key_not_real";
process.env.EMAIL_API_URL = mail.url;
process.env.EMAIL_FROM = "Fan Desk <noreply@example.test>";
const { db } = await import("../../../src/lib/db.ts");
const auth = await import("../../../src/features/auth/service.ts");
const q = await import("../../../src/features/auth/queries.ts");
const { hashPassword } = await import("../../../src/lib/crypto.ts");

after(async () => {
  await mail.stop();
  await closeAppPool();
  await pg.stop();
});

const OLD = "correct-horse-battery";
const NEW = "purple-tractor-window";
const status = (fn: () => Promise<unknown>) => fn().then(() => 0, (e: { status?: number }) => e.status ?? -1);
const user = await q.insertUser("lina@example.com", await hashPassword(OLD), "Lina");
await q.insertSession("tok1", user.id, Date.now() + 60_000);
await q.insertSession("tok2", user.id, Date.now() + 60_000);

test("asking for a reset sends a code only to an address with an account, and answers the same either way", async () => {
  await auth.requestPasswordReset("nobody@example.com");
  await auth.requestPasswordReset("not an email");
  assert.equal(mail.mails.length, 0);
  await auth.requestPasswordReset("Lina@Example.com");
  assert.equal(mail.mails.length, 1);
  assert.deepEqual(mail.mails[0]!.to, ["lina@example.com"]);
  assert.match(mail.mails[0]!.subject, /^\d{6} is your Fan Desk reset code/);
});

test("a wrong code or a weak password changes nothing, and a weak password does not use up the code", async () => {
  const code = codeOf(mail.mails[0]!);
  assert.equal(await status(() => auth.resetPassword("lina@example.com", code === "000000" ? "111111" : "000000", NEW)), 400);
  assert.equal(await status(() => auth.resetPassword("lina@example.com", "12ab", NEW)), 400);
  assert.equal(await status(() => auth.resetPassword("lina@example.com", code, "short")), 400); // too weak
  assert.equal(await status(() => auth.resetPassword("other@example.com", code, NEW)), 400); // the code belongs to the other email
  assert.ok(await auth.login("lina@example.com", OLD, "t1")); // still the old password
});

test("the right code sets the new password, ends every login, and works once", async () => {
  const code = codeOf(mail.mails[0]!);
  await auth.resetPassword("lina@example.com", code, NEW);
  assert.equal(await status(() => auth.login("lina@example.com", OLD, "t2")), 401);
  assert.ok(await auth.login("lina@example.com", NEW, "t3"));
  assert.equal((await db.one<{ n: number }>("SELECT COUNT(*)::int AS n FROM sessions WHERE user_id = ?", [user.id]))!.n, 0);
  assert.equal(await status(() => auth.resetPassword("lina@example.com", code, "another-fine-password")), 400); // the code is used up
});

test("a new request replaces the old code, and an expired code does not work", async () => {
  await q.insertUser("omar@example.com", await hashPassword(OLD), "Omar"); // a fresh person: the attempts above counted against Lina
  await auth.requestPasswordReset("omar@example.com");
  const first = codeOf(mail.mails.at(-1)!);
  await auth.requestPasswordReset("omar@example.com");
  const second = codeOf(mail.mails.at(-1)!);
  if (first !== second) assert.equal(await status(() => auth.resetPassword("omar@example.com", first, "yet-another-password")), 400);
  await db.run("UPDATE password_resets SET expires_at = ?", [Date.now() - 1000]);
  assert.equal(await status(() => auth.resetPassword("omar@example.com", second, "yet-another-password")), 400);
});

test("too many wrong codes are refused for a while", async () => {
  for (let i = 0; i < 6; i++) await status(() => auth.resetPassword("mina@example.com", "000000", NEW));
  assert.equal(await status(() => auth.resetPassword("mina@example.com", "000000", NEW)), 429);
});
