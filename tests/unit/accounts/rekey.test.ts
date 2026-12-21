import assert from "node:assert/strict";
import http from "node:http";
import { after, test } from "node:test";
import { closeAppPool, startTestDb } from "../../support/pgserver.ts";

// A tiny OFMAPI that knows only the account list (all the key check needs) and answers 404 to the rest.
const server = http.createServer((req, res) => {
  const ok = req.url?.split("?")[0] === "/v1/accounts";
  res.writeHead(ok ? 200 : 404, { "Content-Type": "application/json" });
  res.end(JSON.stringify(ok ? { data: [{ id: "acct_rekey", displayName: "Rekey", ofUsername: "rekey", status: "authenticated", isCreator: true }] } : { error: "not found" }));
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
const pg = await startTestDb();
process.env.DATABASE_URL = pg.url;
process.env.DB_POOL_MAX = "1";
process.env.APP_SECRET ||= "ab".repeat(32);
process.env.OFMAPI_BASE_URL = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
const { db } = await import("../../../src/lib/db.ts");
const { decrypt } = await import("../../../src/lib/crypto.ts");
const users = await import("../../../src/features/auth/queries.ts");
const q = await import("../../../src/features/accounts/queries.ts");
const svc = await import("../../../src/features/accounts/service.ts");

after(async () => {
  server.close();
  await closeAppPool();
  await pg.stop();
});

test("a key can be entered again when the old saved key can no longer be unlocked (APP_SECRET was changed)", async () => {
  const user = await users.insertUser("rekey@example.com", "x");
  // A connection whose locked key and webhook belong to another secret: unreadable now.
  await q.insertConnection(user.id, { keyEnc: "v1.AAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAA.AAAA", last4: "0000", teamName: null, teamSlug: null, credits: null, webhookToken: "r".repeat(24), webhookSecretEnc: "v1.AAAAAAAAAAAAAAAA.AAAAAAAAAAAAAAAAAAAAAA.AAAA" });
  await db.run("UPDATE connections SET webhook_id = 'wh_old' WHERE user_id = ?", [user.id]);
  await svc.saveApiKey(user.id, "ofmapi_" + "b".repeat(30));
  const conn = (await q.getConnection(user.id))!;
  assert.equal(decrypt(conn.key_enc), "ofmapi_" + "b".repeat(30));
  assert.equal(conn.webhook_id, null);
});
