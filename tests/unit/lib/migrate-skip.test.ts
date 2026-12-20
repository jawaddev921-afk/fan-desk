import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import pg from "pg";
import { closeAppPool, startTestDb } from "../../support/pgserver.ts";

// A normal cold start (every migration already applied) must not open the session connection: Supabase free has only 15 of them.
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "migrate-skip-"));
fs.mkdirSync(path.join(dir, "migrations"));
fs.writeFileSync(path.join(dir, "migrations", "000_first.sql"), "CREATE TABLE t (x INTEGER);");
process.chdir(dir);
const server = await startTestDb();
const c = new pg.Client({ connectionString: server.url });
await c.connect();
await c.query("CREATE TABLE t (x INTEGER); INSERT INTO t VALUES (7); CREATE TABLE _migrations (name TEXT PRIMARY KEY, applied_at BIGINT NOT NULL); INSERT INTO _migrations VALUES ('000_first.sql', 1)");
await c.end();
process.env.DATABASE_URL = server.url;
process.env.DATABASE_MIGRATE_URL = "postgres://nobody:nope@127.0.0.1:1/none"; // unreachable: touching it would throw
process.env.DB_POOL_MAX = "1";
const { db } = await import("../../../src/lib/db.ts");

after(async () => {
  await closeAppPool();
  await server.stop();
});

test("with every migration applied, the start never connects to the migrate URL", async () => {
  assert.deepEqual(await db.all("SELECT x FROM t"), [{ x: 7 }]);
});
