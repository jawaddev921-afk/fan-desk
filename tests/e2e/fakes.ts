// Fake outside services for the end-to-end tests: OFMAPI and Ollama (the AI). No real credits, keys or fans are touched.
import http from "node:http";
import { startFakeOfmapi } from "../support/fakeofmapi.ts";

export const KEY1 = "ofmapi_testkey_user1_aaaaaaaaaaaa";
export const KEY2 = "ofmapi_testkey_user2_bbbbbbbbbbbb";
export const HOOK_SECRET = "whsec_e2e_secret";

// ------------------------------------------------------------------ fake OFMAPI
type Sent = { acct: string; chat: string; text: string; idem: string; key: string };
export const sent: Sent[] = [];
export const webhookCalls: { method: string; body?: any }[] = [];
const sentByIdem = new Map<string, { id: number }>();

const sara = { id: "acct_aaa111", ofUsername: "sara", displayName: "Sara", status: "authenticated" };
const bella = { id: "acct_bbb222", ofUsername: "bella", displayName: "Bella", status: "authenticated" };

/** Two chats for every account: fan 1000 (wrote just now) and fan 1001 (three days ago). The shared fake answers the reads; keys, webhooks and sends are answered here. */
export const ofmapi = await startFakeOfmapi([0, 3], 1, (req, url, json) => {
  const key = (req.headers.authorization ?? "").replace("Bearer ", "");
  const withBody = (fn: (body: any) => void) => {
    let raw = "";
    req.on("data", (c) => (raw += c)).on("end", () => fn(JSON.parse(raw)));
  };
  if (![KEY1, KEY2].includes(key)) return json(401, { detail: "Unauthenticated." }), true;
  if (url.pathname === "/v1/accounts") return json(200, { data: key === KEY1 ? [sara] : [bella, sara] }), true;
  if (req.method === "POST" && url.pathname === "/v1/webhooks") {
    if (key === KEY2) return json(403, { detail: "Your current plan does not allow access to webhooks." }), true;
    withBody((body) => { webhookCalls.push({ method: "POST", body }); json(201, { id: "wh_1", secret: HOOK_SECRET }); });
    return true;
  }
  if (req.method === "PATCH" && url.pathname === "/v1/webhooks/wh_1") return withBody((body) => { webhookCalls.push({ method: "PATCH", body }); json(200, { id: "wh_1" }); }), true;
  if (req.method === "DELETE" && url.pathname === "/v1/webhooks/wh_1") return webhookCalls.push({ method: "DELETE" }), json(200, {}), true;
  const send = /^\/v1\/accounts\/(\w+)\/conversations\/(\d+)\/messages$/.exec(url.pathname);
  if (send && req.method === "POST") {
    withBody((body) => {
      const idem = String(req.headers["idempotency-key"] ?? "");
      if (!sentByIdem.has(idem)) {
        sent.push({ acct: send[1]!, chat: send[2]!, text: body.text, idem, key });
        sentByIdem.set(idem, { id: 9_000_000 + sent.length });
      }
      json(200, sentByIdem.get(idem));
    });
    return true;
  }
  // Fans who only exist through a webhook have no conversation at the provider.
  const read = /\/conversations\/(\d+)$/.exec(url.pathname);
  if (read && ![1000, 1001].includes(Number(read[1]))) return json(404, { detail: "Not Found" }), true;
  return false;
});

// ------------------------------------------------------------------ fake Ollama
export const ollamaStats = { calls: 0 };
export const ollama = http.createServer(async (req, res) => {
  let raw = "";
  for await (const c of req) raw += c;
  const body = JSON.parse(raw);
  ollamaStats.calls++;
  const user: string = body.messages.at(-1).content;
  const fanLines = [...user.matchAll(/^FAN: (.*)$/gm)].map((m) => m[1]);
  const last = (fanLines.at(-1) ?? "").toLowerCase();
  let d: any = { intent: "casual", needs_human: false, handoff_reason: "", reply: "Hello! How can I help?", summary: "casual chat" };
  if (last.includes("custom")) d = { intent: "buying", needs_human: true, handoff_reason: "custom order", reply: "", summary: "wants a custom" };
  else if (last.includes("spam")) d = { intent: "spam", needs_human: false, handoff_reason: "", reply: "", summary: "spam" };
  else if (last.includes("badprice")) d = { intent: "buying", needs_human: false, handoff_reason: "", reply: "That one is $999 for you.", summary: "asked price" };
  else if (last.includes("again")) d = { intent: "buying", needs_human: false, handoff_reason: "", reply: "Still $15, want me to send it over?", summary: "asked price again" };
  else if (last.includes("price")) d = { intent: "buying", needs_human: false, handoff_reason: "", reply: "The photo set is $15.", summary: "asked price" };
  res.writeHead(200, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ message: { content: JSON.stringify(d) }, prompt_eval_count: 1000, eval_count: 100 }));
});
