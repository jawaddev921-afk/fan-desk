import "server-only";
import { config } from "../config.ts";
import { HttpError } from "../http.ts";

/** A ready Venice client (OpenAI-compatible API). The key stays inside it: callers never see it. */
export type VeniceClient = {
  kind: "venice";
  model: string;
  /** "demo" for the free demo model, so its drafts are never mistaken for Venice's. */
  label?: string;
  /** One chat call that must answer with JSON matching `schema`. */
  chat(system: string, user: string, schema: object, signal?: AbortSignal): Promise<{ content: string; input: number; output: number }>;
};

/** `opts` is for another OpenAI-compatible service (the free demo model): its own base URL, and a plain JSON-object answer with the schema written into the prompt (such services do not all honour json_schema). */
export function veniceClient(apiKey: string, model: string, opts: { baseUrl?: string; jsonObject?: boolean } = {}): VeniceClient {
  return {
    kind: "venice",
    model,
    label: opts.jsonObject ? "demo" : undefined,
    async chat(system, user, schema, signal = AbortSignal.timeout(60_000)) {
      const send = () => fetch(`${opts.baseUrl ?? config.veniceBaseUrl}/chat/completions`, {
        method: "POST",
        headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
        body: JSON.stringify({
          model,
          temperature: 0.7,
          max_tokens: opts.jsonObject ? 800 : 500,
          // gpt-oss "thinks" before it answers and the thinking counts against max_tokens: a long job could leave the JSON cut off (Groq answers 400). Low effort keeps it short.
          ...(opts.jsonObject && /gpt-oss/i.test(model) ? { reasoning_effort: "low" } : {}),
          messages: [{ role: "system", content: opts.jsonObject ? `${system}\n\nAnswer with ONLY one JSON object that matches this JSON schema, nothing else:\n${JSON.stringify(schema)}` : system }, { role: "user", content: user }],
          response_format: opts.jsonObject ? { type: "json_object" } : { type: "json_schema", json_schema: { name: "decision", strict: true, schema } },
        }),
        signal,
      });
      let res = await send();
      if (res.status === 429) {
        // "slow down": wait what the service says (at most 20 s) and try once more; the free demo model allows about one draft a minute
        await new Promise((r) => setTimeout(r, Math.min(Number(res.headers.get("retry-after")) || 5, 20) * 1000));
        res = await send();
      }
      // never put the response body or the key in the error: it ends up in logs
      if (res.status === 429) throw new Error(`${opts.jsonObject ? "The free demo model" : "Venice"} is busy right now (rate limit): wait a minute and send again`);
      if (!res.ok) throw new Error(`${opts.jsonObject ? "Free demo model" : "Venice"} HTTP ${res.status}`);
      const data: any = await res.json();
      return { content: String(data?.choices?.[0]?.message?.content ?? ""), input: data?.usage?.prompt_tokens ?? 0, output: data?.usage?.completion_tokens ?? 0 };
    },
  };
}

/** One tiny call (1 output token) to see that the key works with this model. Throws a plain message the user can act on. */
export async function checkVeniceKey(apiKey: string, model: string): Promise<void> {
  try {
    const res = await fetch(`${config.veniceBaseUrl}/chat/completions`, {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model, max_tokens: 1, messages: [{ role: "user", content: "hi" }] }),
      signal: AbortSignal.timeout(20_000),
    });
    if (res.status === 401 || res.status === 403) throw new HttpError(400, "Venice did not accept this key. Copy it again from venice.ai/settings/api.");
    if (res.status === 402) throw new HttpError(400, "Venice accepted this key, but the account has no credits. Add credits at venice.ai/settings/api, then save the key again.");
    if (!res.ok) throw new HttpError(502, `Venice could not check the key (HTTP ${res.status}). Try again in a moment.`);
  } catch (err) {
    if (err instanceof HttpError) throw err;
    throw new HttpError(502, "Could not reach Venice to check the key. Try again in a moment.");
  }
}
