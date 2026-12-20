import assert from "node:assert/strict";
import { after, test } from "node:test";
import { closeAppPool, startTestDb } from "../../support/pgserver.ts";

const pg = await startTestDb();
process.env.DATABASE_URL = pg.url;
process.env.DB_POOL_MAX = "1";
process.env.APP_SECRET ||= "ab".repeat(32);
delete process.env.RESEND_API_KEY; // sign-up creates the account at once
const auth = await import("../../../src/features/auth/service.ts");
const q = await import("../../../src/features/auth/queries.ts");

after(async () => {
  await closeAppPool();
  await pg.stop();
});

const status = (fn: () => Promise<unknown>) => fn().then(() => 0, (e: { status?: number }) => e.status ?? -1);

test("a person can change their own name (same rules as sign-up) and their password only with the current one", async () => {
  const email = "settings@example.com";
  await auth.signup("Sam", email, "correct-horse-battery", true);
  const user = (await q.getUserByEmail(email))!;

  await auth.changeName(user.id, "  Sam   Lee ");
  assert.equal((await q.getUserByEmail(email))!.name, "Sam Lee");
  assert.equal(await status(() => auth.changeName(user.id, "")), 400);

  assert.equal(await status(() => auth.changePassword(email, "wrong-password-here", "another-long-password")), 400); // the current one is wrong
  assert.equal(await status(() => auth.changePassword(email, "correct-horse-battery", "short")), 400); // too short
  assert.equal(await status(() => auth.changePassword(email, "correct-horse-battery", "a-better-passphrase-1")), 0);
  assert.equal(await status(() => auth.login(email, "correct-horse-battery", "1.2.3.4")), 401); // the old one no longer works
  assert.equal(await status(() => auth.login(email, "a-better-passphrase-1", "1.2.3.4")), 0);
});
