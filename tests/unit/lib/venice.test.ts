import assert from "node:assert/strict";
import http from "node:http";
import { after, test } from "node:test";

// A stand-in for Venice's OpenAI-compatible API that keeps what it was sent.
const sent: { auth: string; body: any }[] = [];
let status = 200;
let busyOnce = false; // answer the next call with 429 and `retry-after: 0`, then work
const server = http.createServer(async (req, res) => {
  let raw = "";
  for await (const c of req) raw += c;
  sent.push({ auth: String(req.headers.authorization ?? ""), body: JSON.parse(raw) });
  if (busyOnce) { busyOnce = false; res.writeHead(429, { "retry-after": "0" }); return res.end("{}"); }
  res.writeHead(status, { "Content-Type": "application/json" });
  res.end(JSON.stringify(status === 200 ? { choices: [{ message: { content: '{"reply":"hi"}' } }], usage: { prompt_tokens: 120, completion_tokens: 8 } } : { error: "secret-detail-vn_KEY" }));
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
process.env.VENICE_BASE_URL = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/v1/`;
process.env.OPENROUTER_BASE_URL = `http://127.0.0.1:${(server.address() as { port: number }).port}/or/v1`;
const { openRouterClient, veniceClient, checkVeniceKey } = await import("../../../src/lib/integrations/venice.ts");
after(() => server.close());

test("a chat call sends the model, both messages and a strict JSON schema with the key as a bearer token, and reads the usage", async () => {
  const r = await veniceClient("vn_KEY", "venice-uncensored-1-2").chat("be her", "hello", { type: "object" });
  assert.deepEqual(r, { content: '{"reply":"hi"}', input: 120, output: 8 });
  const { auth, body } = sent.at(-1)!;
  assert.equal(auth, "Bearer vn_KEY");
  assert.equal(body.model, "venice-uncensored-1-2");
  assert.deepEqual(body.messages.map((m: { role: string }) => m.role), ["system", "user"]);
  assert.deepEqual([body.response_format.type, body.response_format.json_schema.strict], ["json_schema", true]);
});

test("an HTTP error never carries the response body or the key", async () => {
  status = 500;
  try {
    await assert.rejects(veniceClient("vn_KEY", "m").chat("s", "u", {}), (e: Error) => e.message === "Venice HTTP 500" && !e.message.includes("vn_KEY"));
  } finally {
    status = 200;
  }
});

test("checking a key is one 1-token call; a 401 becomes a plain message", async () => {
  await checkVeniceKey("vn_KEY", "venice-uncensored-1-2");
  assert.equal(sent.at(-1)!.body.max_tokens, 1);
  status = 401;
  try {
    await assert.rejects(checkVeniceKey("vn_BAD", "m"), (e: { status?: number; message: string }) => e.status === 400 && /did not accept this key/.test(e.message));
  } finally {
    status = 200;
  }
});

test("an account without credits (402) gets a message that says so, not a vague retry", async () => {
  status = 402;
  try {
    await assert.rejects(checkVeniceKey("vn_KEY", "m"), (e: { status?: number; message: string }) => e.status === 400 && /no credits/.test(e.message));
  } finally {
    status = 200;
  }
});

test("the free demo mode uses its own base URL, asks for a plain JSON object and puts the schema in the prompt", async () => {
  const demo = veniceClient("demo_KEY", "free-model", { baseUrl: `http://127.0.0.1:${(server.address() as { port: number }).port}/api/v1`, jsonObject: true });
  assert.equal(demo.label, "demo");
  await demo.chat("be her", "hello", { type: "object", properties: { reply: { type: "string" } } });
  const { auth, body } = sent.at(-1)!;
  assert.equal(auth, "Bearer demo_KEY");
  assert.deepEqual(body.response_format, { type: "json_object" });
  assert.ok(body.messages[0].content.includes("ONLY one JSON object") && body.messages[0].content.includes('"reply"'));
});

test("OpenRouter: only providers that do not collect chats, a plain JSON answer, and errors that name OpenRouter", async () => {
  await openRouterClient("or_KEY", "a/b").chat("be her", "hello", { type: "object" });
  const { auth, body } = sent.at(-1)!;
  assert.deepEqual([auth, body.provider, body.response_format], ["Bearer or_KEY", { data_collection: "deny" }, { type: "json_object" }]);
  status = 402;
  try {
    await assert.rejects(checkVeniceKey("or_KEY", "a/b", "OpenRouter"), /OpenRouter accepted this key, but the account has no credits/);
    await assert.rejects(openRouterClient("or_KEY", "a/b").chat("s", "u", {}), /^Error: OpenRouter HTTP 402$/);
  } finally {
    status = 200;
  }
});

test("a 429 (slow down) is tried once more after the wait; if it stays busy the message says so, in plain words", async () => {
  busyOnce = true;
  const r = await veniceClient("vn_KEY", "m").chat("s", "u", {});
  assert.equal(r.content, '{"reply":"hi"}'); // the second call worked
  status = 429;
  try {
    await assert.rejects(veniceClient("vn_KEY", "m", { jsonObject: true }).chat("s", "u", {}), (e: Error) => /free demo model is busy/.test(e.message) && !e.message.includes("vn_KEY"));
  } finally {
    status = 200;
  }
});

test("a gpt-oss demo model is told to think briefly, so its answer is never cut off by the thinking", async () => {
  const base = `http://127.0.0.1:${(server.address() as { port: number }).port}/api/v1`;
  await veniceClient("k", "openai/gpt-oss-120b", { baseUrl: base, jsonObject: true }).chat("s", "u", {});
  assert.deepEqual([sent.at(-1)!.body.reasoning_effort, sent.at(-1)!.body.max_tokens], ["low", 800]);
  await veniceClient("k", "qwen/qwen3.8-27b", { baseUrl: base, jsonObject: true }).chat("s", "u", {});
  assert.equal(sent.at(-1)!.body.reasoning_effort, undefined); // other models do not take it
  await veniceClient("k", "venice-uncensored-1-2").chat("s", "u", {});
  assert.deepEqual([sent.at(-1)!.body.reasoning_effort, sent.at(-1)!.body.max_tokens], [undefined, 500]); // Venice is unchanged
});
