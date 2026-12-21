import assert from "node:assert/strict";
import { after, test } from "node:test";
import { startFakeOfmapi } from "../../support/fakeofmapi.ts";
import { closeAppPool, startTestDb } from "../../support/pgserver.ts";

const pg = await startTestDb();
const fake = await startFakeOfmapi([1]);
process.env.DATABASE_URL = pg.url;
process.env.DB_POOL_MAX = "1";
process.env.APP_SECRET ||= "ab".repeat(32);
process.env.OFMAPI_BASE_URL = fake.base;
const { encrypt } = await import("../../../src/lib/crypto.ts");
const users = await import("../../../src/features/auth/queries.ts");
const accounts = await import("../../../src/features/accounts/queries.ts");
const creator = await import("../../../src/features/creator/service.ts");

after(async () => {
  await fake.stop();
  await closeAppPool();
  await pg.stop();
});

const user = await users.insertUser("tags@example.com", "x");
await accounts.insertConnection(user.id, { keyEnc: encrypt("ofmapi_test_key_000000000000"), last4: "0000", teamName: null, teamSlug: null, credits: null, webhookToken: "t".repeat(24), webhookSecretEnc: encrypt("s") });
await accounts.insertAccount("acct_tags", user.id, "tags", "Tags", "{}");

test("the creators an account follows are read page by page, so a message can tag them", async () => {
  const list = await creator.followingsOf(user.id, "acct_tags");
  assert.equal(list.length, 25); // three pages of 10, 10 and 5
  assert.deepEqual(list[0], { id: 5000, username: "creator0", name: "Tom & Jerry", avatar: null }); // the name is plain text, not HTML
  assert.equal(new Set(list.map((f) => f.id)).size, 25);
});
