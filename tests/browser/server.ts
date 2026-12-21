// Preview server for the headed Playwright browser tests (tests/browser).
// One isolated stack: an in-process Postgres (PGlite), a fake OFMAPI and a fake local AI, plus the real app in `next dev`.
// No real keys, credits, fans, or the developer's .env/database are touched. Runs until SIGINT/SIGTERM (Playwright stops it).
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { startFakeOfmapi } from "../support/fakeofmapi.ts";
import { startTestDb } from "../support/pgserver.ts";

const ROOT = path.resolve(import.meta.dirname, "../..");
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "fan-desk-browser-"));
const PORT = Number(process.env.PW_PORT ?? 3310);
const READY_PORT = Number(process.env.PW_READY_PORT ?? 3311);
const BASE = `http://localhost:${PORT}`;
const APP_SECRET = crypto.randomBytes(32).toString("hex");

process.on("unhandledRejection", (err) => console.error("[browser-server] unhandled rejection", err));
process.on("uncaughtException", (err) => console.error("[browser-server] uncaught exception", err));

// Test fixture identities: also used by helpers.ts/specs.
const OWNER = { name: "Olivia Owner", email: "owner@fan-desk.test", password: "owner-password-123" };
const MEMBER = { name: "Mia Member", email: "member@fan-desk.test", password: "member-password-123" };
const OTHER_MEMBER = { name: "Owen Other", email: "other@fan-desk.test", password: "other-password-123" };
const A1 = "acct_aaaaaaaaaaaaaaaaaaaaaa"; // Sara
const A2 = "acct_bbbbbbbbbbbbbbbbbbbbbb"; // Lexi

// ---- fake external services -------------------------------------------------------------
const ofmapi = await startFakeOfmapi([0, 0, 1, 2, 3, 5, 8, 13]);
let aiRequests = 0;
const ai = http.createServer(async (req, res) => {
  let raw = "";
  for await (const c of req) raw += c;
  aiRequests++;
  let content = "";
  try {
    const body = JSON.parse(raw);
    const user: string = String(body.messages?.at?.(-1)?.content ?? "");
    const last = ([...user.matchAll(/^FAN: (.*)$/gm)].at(-1)?.[1] ?? "").toLowerCase();
    const intent = last.includes("price") || last.includes("pics") ? "buying" : "casual";
    content = JSON.stringify({
      intent,
      needs_human: false,
      handoff_reason: "",
      reply: intent === "buying" ? "The photo set is $15. Want me to send it?" : "Hello! What are you looking for today?",
      summary: intent === "buying" ? "Asking for prices." : "Casual hello.",
    });
  } catch {
    content = JSON.stringify({ intent: "casual", needs_human: false, handoff_reason: "", reply: "Hello!", summary: "Casual hello." });
  }
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ message: { content }, prompt_eval_count: 120, eval_count: 40 }));
});
await new Promise<void>((resolve) => ai.listen(0, "127.0.0.1", () => resolve()));
const aiPort = (ai.address() as import("node:net").AddressInfo).port;

// ---- database + app ---------------------------------------------------------------------
const db = await startTestDb();
const env: NodeJS.ProcessEnv = {
  ...process.env,
  NODE_ENV: "development",
  NEXT_TELEMETRY_DISABLED: "1",
  NEXT_DIST_DIR: ".next-browser", // never overwrite a developer's .next
  APP_SECRET,
  DATABASE_URL: db.url,
  DB_POOL_MAX: "1",
  PORT: String(PORT),
  OFMAPI_BASE_URL: ofmapi.base,
  AI_PROVIDER: "ollama",
  OLLAMA_URL: `http://127.0.0.1:${aiPort}`,
  REPLY_DEBOUNCE_MS: "400",
  PUBLIC_URL: "https://fan-desk.test",
  ALLOW_SIGNUP: "true",
  TRUST_PROXY: "false",
  RESEND_API_KEY: "", // no real mail: sign-up creates the account at once
  REQUIRE_EMAIL_VERIFICATION: "false",
  CRON_SECRET: "browser-cron-secret",
};
delete env.VERCEL; // keep the local background worker running
for (const k of ["ANTHROPIC_API_KEY", "VENICE_API_KEY", "DEMO_AI", "DEMO_OLLAMA_URL"]) delete env[k];

const NEXT = path.join(ROOT, "node_modules/next/dist/bin/next");
const server = spawn(process.execPath, [NEXT, "dev", "--webpack", "-p", String(PORT)], { cwd: ROOT, env, stdio: ["ignore", "pipe", "pipe"], detached: true });
let serverLog = "";
server.stdout.on("data", (d) => { serverLog += d; if (process.env.PW_VERBOSE) process.stdout.write(d); });
server.stderr.on("data", (d) => { serverLog += d; if (process.env.PW_VERBOSE) process.stderr.write(d); });

let stopping = false;
let readyServer: http.Server;
async function stop(): Promise<void> {
  if (stopping) return;
  stopping = true;
  const pid = server.pid;
  if (pid) {
    // `next dev` forks its server: signal the whole process group, then make sure it is gone.
    const signal = (sig: NodeJS.Signals) => {
      try { process.kill(-pid, sig); } catch { try { server.kill(sig); } catch { /* already gone */ } }
    };
    signal("SIGTERM");
    for (let i = 0; i < 20; i++) {
      if (server.exitCode !== null || server.signalCode !== null) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    signal("SIGKILL");
  }
  if (readyServer) await new Promise<void>((r) => readyServer.close(() => r()));
  await new Promise<void>((r) => ai.close(() => r()));
  await ofmapi.stop();
  await db.stop();
  fs.rmSync(TMP, { recursive: true, force: true });
  process.exit(0);
}
process.on("SIGINT", () => void stop());
process.on("SIGTERM", () => void stop());

for (let i = 0; ; i++) {
  const ok = await fetch(`${BASE}/api/health`).then((r) => r.ok, () => false);
  if (ok) break;
  if (i > 300) {
    console.error("next dev did not start:\n" + serverLog);
    await stop();
  }
  await new Promise((r) => setTimeout(r, 200));
}

// ---- seeding over the real API (plus direct DB rows, like scripts/demo.ts) -----------------
async function signup(user: { name: string; email: string; password: string }): Promise<string> {
  const res = await fetch(`${BASE}/api/auth/signup`, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-Requested-With": "fan-desk" },
    body: JSON.stringify({ ...user, terms: true }),
  });
  if (!res.ok) throw new Error(`signup ${user.email} failed: ${res.status} ${await res.text()}`);
  const cookie = res.headers.get("set-cookie")?.split(";")[0] ?? "";
  if (!cookie) throw new Error(`signup ${user.email} returned no session cookie`);
  return cookie;
}
const ownerCookie = await signup(OWNER);
await signup(MEMBER);
await signup(OTHER_MEMBER);

const api = async (method: string, p: string, body?: unknown, cookie = ownerCookie) => {
  const res = await fetch(`${BASE}${p}`, {
    method,
    headers: { "Content-Type": "application/json", "X-Requested-With": "fan-desk", Cookie: cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const text = await res.text();
  if (!res.ok) throw new Error(`${method} ${p} failed: ${res.status} ${text}`);
  return text ? JSON.parse(text) : {};
};

// Import app modules only after the server's login/signup already ran the migrations.
process.env.DATABASE_URL = db.url;
process.env.DB_POOL_MAX = "1";
process.env.APP_SECRET = APP_SECRET;
const { encrypt } = await import("../../src/lib/crypto.ts");
const { db: appDb } = await import("../../src/lib/db.ts");
const q = await import("../../src/features/accounts/queries.ts");
const svc = await import("../../src/features/accounts/service.ts");

const ownerId = (await appDb.one<{ id: number }>("SELECT id FROM users WHERE email = ?", [OWNER.email]))!.id;
await q.insertConnection(ownerId, {
  keyEnc: encrypt("ofmapi_test_owner_key_000000000000"),
  last4: "0001",
  teamName: "Fan Desk Test",
  teamSlug: "fan-desk-test",
  credits: 100,
  webhookToken: "b".repeat(24),
  webhookSecretEnc: encrypt("webhook-secret"),
});
await q.insertAccount(A1, ownerId, "sara_creator", "Sara", "{}");
await q.insertAccount(A2, ownerId, "lexi_creator", "Lexi", "{}");
const baseSettings = { persona: "Friendly, warm, short messages.", menu: [{ item: "Photo set", price: 15, details: "20 photos" }], rules: [], humanSpendThreshold: 100, ai_enabled: false, send_mode: "draft" };
await api("PUT", `/api/accounts/${A1}`, { ...baseSettings, name: "Sara" });
await api("PUT", `/api/accounts/${A2}`, { ...baseSettings, name: "Lexi" });

const memberId = (await appDb.one<{ id: number }>("SELECT id FROM users WHERE email = ?", [MEMBER.email]))!.id;
const otherId = (await appDb.one<{ id: number }>("SELECT id FROM users WHERE email = ?", [OTHER_MEMBER.email]))!.id;
const invite = await svc.teamInvite(ownerId);
for (const id of [memberId, otherId]) {
  await svc.joinTeam(id, invite);
  await svc.approveMember(ownerId, id, [A1, A2], "Chatter", ["inbox.view"]);
}

// Let the background worker import the fake chats (two accounts × 8 conversations) before the tests start.
let ready = false;
for (let i = 0; i < 120 && !ready; i++) {
  const row = await appDb.one<{ n: number; accounts: number }>("SELECT COUNT(*)::int AS n, COUNT(DISTINCT account_id)::int AS accounts FROM fans WHERE last_message_at IS NOT NULL");
  ready = !!row && row.n >= 16 && row.accounts >= 2;
  if (!ready) await new Promise((r) => setTimeout(r, 250));
}
if (!ready) {
  console.error("fake chats were not imported by the worker; server log:\n" + serverLog.slice(-3000));
  await stop();
}
readyServer = http.createServer((_req, res) => {
  res.writeHead(200, { "Content-Type": "text/plain" });
  res.end("ready");
});
await new Promise<void>((resolve) => readyServer.listen(READY_PORT, "127.0.0.1", () => resolve()));
console.log(`\nFan Desk browser tests ready: ${BASE}  (owner ${OWNER.email}, member ${MEMBER.email}, ${aiRequests} fake AI calls)\n`);
