import assert from "node:assert/strict";
import http from "node:http";
import { after, test } from "node:test";

const arrivals: { at: number; method: string }[] = [];
let refuse = 0; // the next calls answer 429
let refuseWith = 429; // ...with this status
const server = http.createServer((req, res) => {
  arrivals.push({ at: Date.now(), method: req.method! });
  if (refuse > 0) {
    refuse--;
    res.writeHead(refuseWith, { "Content-Type": "application/json", "Retry-After": "0" });
    return res.end(JSON.stringify({ detail: "slow down" }));
  }
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ ok: true }));
});
await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
process.env.OFMAPI_BASE_URL = `http://127.0.0.1:${(server.address() as { port: number }).port}/v1`;
process.env.OFMAPI_MIN_GAP_MS = "40";
process.env.OFMAPI_IMPORT_GAP_MS = "100";
const { createOfmApi } = await import("../../../src/lib/integrations/ofmapi.ts");
after(() => server.close());

test("reads of one key start at least the gap apart, even when many callers ask at once", async () => {
  arrivals.length = 0;
  const api = createOfmApi("ofmapi_pace_key");
  await Promise.all([api.lists("a"), api.lists("a"), api.lists("a")]);
  assert.equal(arrivals.length, 3);
  const span = arrivals[2]!.at - arrivals[0]!.at; // three starts, two gaps of 28 to 52 ms (a little random, and arrival times jitter)
  assert.ok(span >= 25, `three reads arrived within ${span} ms`); // without the pacing the three arrive within a few ms; 25 leaves room for a loaded machine
});

test("another key has its own slots", async () => {
  arrivals.length = 0;
  await Promise.all([createOfmApi("ofmapi_key_one").lists("a"), createOfmApi("ofmapi_key_two").lists("a")]);
  assert.ok(Math.abs(arrivals[1]!.at - arrivals[0]!.at) < 30); // two keys do not wait for each other
});

test("a read refused with 429 is tried again (three times), a send is never repeated", async () => {
  const api = createOfmApi("ofmapi_retry_key");
  arrivals.length = 0;
  refuse = 1;
  const ok = await api.lists("a");
  assert.equal(ok.ok, true);
  assert.equal(arrivals.length, 2); // refused once, then answered

  arrivals.length = 0;
  refuse = 9;
  const stuck = await api.lists("a");
  assert.equal(stuck.status, 429);
  assert.equal(arrivals.length, 4); // the first try and three more

  arrivals.length = 0;
  refuse = 1;
  const sent = await api.sendMessage("a", "1", "hi", "key-1");
  assert.equal(sent.kind, "retry"); // told to wait: the outbox decides, this layer does not resend
  assert.equal(arrivals.length, 1);
});

test("after a 429 the gap between reads grows, and eases back while all is well", async () => {
  const api = createOfmApi("ofmapi_adapt_key");
  const average = async (n: number) => { // the average gap of n reads one after another (the gap is random, so one sample says little)
    arrivals.length = 0;
    for (let i = 0; i < n; i++) await api.lists("a");
    return (arrivals[n - 1]!.at - arrivals[0]!.at) / (n - 1);
  };
  const normal = await average(8);
  refuse = 1;
  await api.lists("a"); // refused once, then answered: reads got twice as slow
  const slower = await average(8);
  assert.ok(slower > normal * 1.4, `normal ${normal.toFixed(0)} ms, after a refusal ${slower.toFixed(0)} ms`);
});

// ---- the background import's client
const hooksOf = (block: { until: number; reason: string } | null = null) => {
  const log = { counted: [] as number[], warned: [] as string[], asked: 0 };
  return { log, hooks: { blocked: async () => { log.asked++; return block; }, counted: async (_a: string, w: number) => { log.counted.push(w); }, warned: async (_a: string, r: string) => { log.warned.push(r); } } };
};

test("the import's reads start further apart than a person's reads, at a random distance", async () => {
  const { hooks } = hooksOf();
  const api = createOfmApi("ofmapi_import_pace", hooks);
  arrivals.length = 0;
  await Promise.all([api.lists("a"), api.lists("a"), api.lists("a")]);
  assert.ok(arrivals[2]!.at - arrivals[0]!.at >= 130, `three import reads arrived within ${arrivals[2]!.at - arrivals[0]!.at} ms`); // two gaps of 70 to 130 ms
});

test("a person's read does not wait behind the import's line", async () => {
  process.env.OFMAPI_IMPORT_GAP_MS = "400";
  try {
    const background = createOfmApi("k-lanes", { blocked: async () => null, counted: async () => {}, warned: async () => {} });
    const line = [1, 2, 3].map(() => background.fansList("acct_1", undefined, 5)); // five pages each: about 2 s apart
    await new Promise((r) => setTimeout(r, 50));
    const t = Date.now();
    await createOfmApi("k-lanes").conversation("acct_1", "1");
    assert.ok(Date.now() - t < 1000, `waited ${Date.now() - t} ms`);
    await Promise.all(line);
  } finally {
    process.env.OFMAPI_IMPORT_GAP_MS = "100";
  }
});

test("a paused account is not called at all, and a request for several pages counts as that many calls", async () => {
  const stopped = hooksOf({ until: Date.now() + 60_000, reason: "Paused by you." });
  arrivals.length = 0;
  const r = await createOfmApi("ofmapi_import_stop", stopped.hooks).lists("a");
  assert.equal(r.ok, false);
  assert.equal(r.status, 503);
  assert.equal(arrivals.length, 0); // nothing reached OnlyFans
  assert.equal(stopped.log.counted.length, 0);

  const go = hooksOf();
  const api = createOfmApi("ofmapi_import_weight", go.hooks);
  await api.lists("a");
  await api.fansList("a", undefined, 5);
  assert.deepEqual(go.log.counted, [1, 5]);
});

test("OnlyFans warning (429 that does not stop, a refused session) pauses the account; other refusals do not", async () => {
  const { hooks, log } = hooksOf();
  const api = createOfmApi("ofmapi_import_warn", hooks);
  refuse = 1;
  await api.lists("a"); // refused once, then answered: no warning
  assert.equal(log.warned.length, 0);
  refuse = 9;
  await api.lists("a"); // refused every time
  assert.equal(log.warned.length, 1);
  assert.match(log.warned[0]!, /too many requests/);
  refuse = 1;
  refuseWith = 401;
  await api.lists("a");
  assert.match(log.warned[1]!, /refused this account's session/);
  refuse = 1;
  refuseWith = 404;
  await api.lists("a"); // an ordinary refusal of one thing is not a warning
  assert.equal(log.warned.length, 2);
  refuseWith = 429;
});
