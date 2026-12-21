import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { closeAppPool, startTestDb } from "../../support/pgserver.ts";

// With DATABASE_MIGRATE_URL set (a transaction pooler for DATABASE_URL), migrations run on their own session connection.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "migrate-url-"));
fs.mkdirSync(path.join(dir, "migrations"));
fs.writeFileSync(path.join(dir, "migrations", "000_first.sql"), "CREATE TABLE t (x INTEGER); INSERT INTO t VALUES (7);");
process.chdir(dir);
const server = await startTestDb();
process.env.DATABASE_URL = server.url;
process.env.DATABASE_MIGRATE_URL = server.url;
process.env.DB_POOL_MAX = "1";
const { db } = await import("../../../src/lib/db.ts");

after(async () => {
  await closeAppPool();
  await server.stop();
});

test("migrations apply through the migrate URL, and the runtime pool then reads the result", async () => {
  assert.deepEqual(await db.all("SELECT x FROM t"), [{ x: 7 }]);
  assert.equal((await db.one<{ n: number }>("SELECT COUNT(*)::int AS n FROM _migrations"))!.n, 1);
});
