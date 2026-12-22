import assert from "node:assert/strict";
import fs from "node:fs";
import { after, test } from "node:test";
import { closeAppPool, startTestDb } from "../../support/pgserver.ts";

const pg = await startTestDb();
process.env.DATABASE_URL = pg.url;
process.env.DB_POOL_MAX = "1";
process.env.APP_SECRET ||= "ab".repeat(32);
const { db } = await import("../../../src/lib/db.ts");
const q = await import("../../../src/features/accounts/queries.ts");

after(async () => {
  await closeAppPool();
  await pg.stop();
});

test("migration 054: a built-in Analyst nobody holds is removed, one a member holds becomes a custom role, nothing else is touched", async () => {
  await db.run("INSERT INTO users (email, pw_hash, name, created_at) VALUES ('a@t.test','x','A',1), ('b@t.test','x','B',1), ('m@t.test','x','M',1)");
  const [a, b, m] = (await db.all<{ id: number }>("SELECT id FROM users ORDER BY id")).map((r) => r.id);
  for (const o of [a, b]) {
    await q.ensureRoles(o);
    await db.run("INSERT INTO team_roles (owner_id, name, permissions, builtin, position, created_at) VALUES (?, 'Analyst', '[\"inbox.view\"]', TRUE, 5, 1)", [o]); // what an old database still has
  }
  await db.run("INSERT INTO team_members (user_id, owner_id, status, created_at, role) VALUES (?, ?, 'active', 1, 'Analyst')", [m, b]);

  for (const stmt of fs.readFileSync("migrations/054_drop_analyst.sql", "utf8").replace(/^\s*--.*$/gm, "").split(";").map((s) => s.trim()).filter(Boolean)) await db.run(stmt);

  assert.deepEqual((await q.rolesOf(a)).map((r) => r.name), ["Chatter", "Account Manager", "Team Manager", "Supervisor", "Owner"]); // nobody held it: gone
  const kept = (await q.rolesOf(b)).find((r) => r.name === "Analyst");
  assert.deepEqual([kept?.builtin, kept?.permissions], [false, ["inbox.view"]]); // a member holds it: stays, as a custom role
  assert.equal((await q.membershipOf(m))?.role, "Analyst");
  assert.equal((await q.rolesOf(b)).filter((r) => r.builtin).length, 5); // the real built-ins are untouched
});
