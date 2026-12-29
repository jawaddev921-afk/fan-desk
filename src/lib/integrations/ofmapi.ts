import "server-only";
import { config } from "../config.ts";
import { singleton } from "../singleton.ts";

export type ApiResult = { ok: boolean; status: number; body: any; retryAfterMs: number };

export type SendResult =
  | { kind: "sent"; messageId: string | null }
  | { kind: "retry"; error: string; retryAfterMs: number } // definitely not sent; safe to retry with the same key
  | { kind: "unknown"; error: string } // may have been sent: never resend automatically
  | { kind: "failed"; error: string }; // permanent

export const apiMessage = (r: ApiResult): string => String(r.body?.detail ?? r.body?.title ?? r.body?.message ?? r.body?.error ?? `HTTP ${r.status}`).slice(0, 300);

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
/** Per key: when the next import read may start, when the next live read may (a person or Jazz waits for it, so it never stands in the import's line), and how many times slower than the base gap reads go now (it doubles when OnlyFans says "too many requests" and eases back while all is well). */
const slots = () => singleton("ofmapi-slots", () => new Map<string, { next: number; live: number; scale: number }>());
const slotOf = (key: string) => { const m = slots(); const s = m.get(key) ?? { next: 0, live: 0, scale: 1 }; m.set(key, s); return s; };
const MAX_SCALE = 8;
/** Waits for this key's next free slot and books the one after it: `gap` (a little random, like a person) for each page the call reads. */
async function takeSlot(key: string, gap: number, weight: number, live: boolean): Promise<void> {
  const s = slotOf(key);
  const at = Math.max(Date.now(), live ? s.live : s.next);
  const free = at + gap * s.scale * weight * (0.7 + Math.random() * 0.6);
  if (live) s.live = free;
  s.next = Math.max(s.next, free); // the import also keeps its distance from live reads
  if (at > Date.now()) await sleep(at - Date.now());
}
/** The provider asked to wait: no read of this key starts before then, reads get twice as slow, and this caller waits too. */
async function slowDown(key: string, ms: number): Promise<void> {
  const s = slotOf(key);
  s.next = Math.max(s.next, Date.now() + ms);
  s.live = Math.max(s.live, Date.now() + ms);
  s.scale = Math.min(s.scale * 2, MAX_SCALE);
  await sleep(ms);
}
/** A read went through: reads ease back toward the base gap. */
const eased = (key: string) => { const s = slotOf(key); s.scale = Math.max(1, s.scale * 0.97); };

/** What the safe import asks of whoever owns the accounts (accounts/service.ts): it stops, counts and warns by account. */
export type ImportHooks = {
  /** Why this account must not be called now (a pause, the day's budget used up) and until when, or null. */
  blocked(accountId: string): Promise<{ until: number; reason: string } | null>;
  /** A call was made (a request for several pages counts as that many). */
  counted(accountId: string, weight: number): Promise<void>;
  /** OnlyFans warned: too many requests that did not stop after waiting, or a refused session. */
  warned(accountId: string, reason: string): Promise<void>;
};
const accountOf = (path: string) => { const m = /^\/accounts\/([^/?]+)/.exec(path); return m ? decodeURIComponent(m[1]!) : null; };

/**
 * An OFMAPI client bound to one user's key. The base URL is fixed by the server config, never by user input.
 * With `importHooks` it is the background import's client: a slower, random pace (`ofmapiImportGapMs`), a stop while the account is paused or out of calls for the day,
 * and a pause after a warning from OnlyFans.
 */
export function createOfmApi(key: string, importHooks?: ImportHooks) {
  const baseGap = importHooks ? config.ofmapiImportGapMs : config.ofmapiMinGapMs;
  /**
   * One call. Reads share the key's slots (all callers of one key in this process; live reads and the import each have their own line, so a long import cannot starve the polls or a reply) and start at least `baseGap` apart; a read the provider
   * refuses with 429 waits what it asked for (at most 20 s) and tries again, three times. Sends are never delayed or repeated here.
   */
  async function request(method: string, path: string, body?: unknown, extra: Record<string, string> = {}, timeoutMs = method === "GET" ? 60_000 : 30_000): Promise<ApiResult> {
    const read = method === "GET";
    const paced = read && baseGap > 0;
    const accountId = importHooks && read ? accountOf(path) : null;
    const weight = Math.max(1, Number(/[?&]pages=(\d+)/.exec(path)?.[1] ?? 1));
    if (accountId) {
      const block = await importHooks!.blocked(accountId);
      if (block) return { ok: false, status: 503, body: { detail: block.reason, paused: true }, retryAfterMs: Math.max(1_000, block.until - Date.now()) };
    }
    for (let attempt = 0; ; attempt++) {
      if (paced) await takeSlot(key, baseGap, weight, !importHooks);
      const res = await fetch(`${config.ofmapiBaseUrl}${path}`, {
        method,
        headers: {
          Authorization: `Bearer ${key}`,
          Accept: "application/json",
          ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
          ...extra,
        },
        body: body !== undefined ? JSON.stringify(body) : undefined,
        signal: AbortSignal.timeout(timeoutMs), // reads from OnlyFans are sometimes slow; a send must not wait that long
      });
      const out: ApiResult = {
        ok: res.ok,
        status: res.status,
        body: await res.json().catch(() => null),
        retryAfterMs: Number(res.headers.get("retry-after") ?? 10) * 1000,
      };
      if (accountId) await importHooks!.counted(accountId, weight);
      if (paced && res.status === 429 && attempt < 3) {
        await slowDown(key, Math.min(out.retryAfterMs, 20_000));
        continue;
      }
      if (accountId && (res.status === 429 || res.status === 401)) await importHooks!.warned(accountId, res.status === 401 ? "OnlyFans refused this account's session (HTTP 401)." : "OnlyFans kept saying 'too many requests' even after waiting.");
      if (paced && res.ok) eased(key);
      return out;
    }
  }

  const enc = encodeURIComponent;
  const page = (cursor?: string) => (cursor ? `?cursor=${enc(cursor)}` : "");

  return {
    /** Checks the key and lists the connected accounts in one call: `{ data: [{ id, ofUsername, displayName, status, ... }] }`. */
    listAccounts: () => request("GET", "/accounts"),
    /** One page (10) of the account's conversations, newest first: `{ conversations, cursor, hasMore }`. */
    inbox: (account: string, cursor?: string) => request("GET", `/accounts/${enc(account)}/inbox${page(cursor)}`),
    /** One page (40) of the creator's Vault: `{ media: [{ id, type, duration, canView, hasError, downloadUrls: { thumb, ... } }], cursor, hasMore }`. */
    vaultMedia: (account: string, o: { cursor?: string; folder?: string; type?: string; query?: string } = {}) => {
      const q = [o.cursor && `cursor=${enc(o.cursor)}`, o.folder && `category=${enc(o.folder)}`, o.type && o.type !== "all" && `type=${enc(o.type)}`, o.query && `query=${enc(o.query)}`].filter(Boolean).join("&");
      return request("GET", `/accounts/${enc(account)}/vault/media${q ? `?${q}` : ""}`);
    },
    /** The Vault's folders: `{ categories: [{ id, name, photosCount, videosCount, audiosCount }], cursor, hasMore }`. */
    vaultFolders: (account: string, cursor?: string) => request("GET", `/accounts/${enc(account)}/vault/categories${page(cursor)}`),
    /** Members of one OnlyFans list, `pages` pages of 10 per call (about a second each): `{ users: [{ id, username, subscribedAt, ... }], cursor, hasMore }`. */
    listMembers: (account: string, listId: string, cursor?: string, pages = 5) => request("GET", `/accounts/${enc(account)}/lists/${enc(listId)}/members?pages=${pages}${cursor ? `&cursor=${enc(cursor)}` : ""}`),
    /** Spend per fan (up to a handful of ids): `{ fans: [{ fanId, total, subscriptions, tips, messages, posts, streams }] }`. */
    fansSpend: (account: string, ids: string[]) => request("GET", `/accounts/${enc(account)}/fans/spend?ids=${ids.map(enc).join(",")}`),
    /** Fans whose name or username matches: `{ fans: [{ id, username, subscribedAt, subscriptionExpiresAt, ... }] }`. */
    fansSearch: (account: string, query: string) => request("GET", `/accounts/${enc(account)}/fans?pages=1&query=${enc(query)}`),
    /** Up to 10 profiles at once: `{ users: [{ id, username, about, isVerified, isPerformer, ... }] }`. */
    users: (account: string, ids: string[]) => request("GET", `/accounts/${enc(account)}/users?ids=${ids.map(enc).join(",")}`),
    /** The creator's OnlyFans lists: `{ lists: [{ id, name, type, usersCount }], cursor, hasMore }`. */
    lists: (account: string, cursor?: string) => request("GET", `/accounts/${enc(account)}/lists${page(cursor)}`),
    /** The fan roster (every subscriber): `{ fans: [{ id, username, name, avatar, subscribedAt, subscriptionExpiresAt }], cursor, hasMore }`. `pages` pages (10 fans each) per request. */
    fansList: (account: string, cursor?: string, pages = 5) => request("GET", `/accounts/${enc(account)}/fans?type=all&pages=${pages}${cursor ? `&cursor=${enc(cursor)}` : ""}`),
    /** The payment ledger, newest first: `{ transactions: [{ id, type, amount, netAmount, fee, status, description, createdAt, user: { id, username } }], cursor, hasMore }`. `pages` pages (10 each) per request. There is no filter by fan. */
    transactions: (account: string, cursor?: string, pages = 5) => request("GET", `/accounts/${enc(account)}/transactions?start=2015-01-01T00:00:00Z&pages=${pages}${cursor ? `&cursor=${enc(cursor)}` : ""}`),
    /** The creators this account follows (the ones a message can tag): `{ followings: [{ id, username, name, avatar }], cursor, hasMore }`. */
    followings: (account: string, cursor?: string) => request("GET", `/accounts/${enc(account)}/followings${page(cursor)}`),
    /** One page of a conversation's messages, newest first: `{ messages, cursor, hasMore }`. `userId` is the fan's OnlyFans id. */
    conversation: (account: string, userId: string, cursor?: string) => request("GET", `/accounts/${enc(account)}/conversations/${enc(userId)}${page(cursor)}`),
    /**
     * A media file the API listed for a message. Its link is on the API's own host and needs the key, so only that host is allowed:
     * this never fetches an address chosen by a user. Returns the raw response (to stream on) or null.
     */
    async download(url: string, range?: string): Promise<Response | null> {
      const base = new URL(config.ofmapiBaseUrl);
      let target: URL;
      try {
        target = new URL(url);
      } catch {
        return null;
      }
      if (target.origin !== base.origin) return null;
      for (let attempt = 0; ; attempt++) {
        try {
          return await fetch(target, { headers: { Authorization: `Bearer ${key}`, ...(range && { Range: range }) }, signal: AbortSignal.timeout(60_000) });
        } catch (err) {
          if (attempt >= 1) throw err; // a connect timeout or a dropped connection happens now and then: try once more before giving up
          await new Promise((resolve) => setTimeout(resolve, 700));
        }
      }
    },
    /** `{ url, events, accountFilter, description }` -> `{ id, secret }` (the secret is shown only once). */
    createWebhook: (payload: unknown) => request("POST", "/webhooks", payload),
    deleteWebhook: (id: string) => request("DELETE", `/webhooks/${enc(id)}`),
    /** Changes a webhook in place (`events` replaces the whole list). Its signing secret stays: OFMAPI changes that only through a separate rotate call. */
    updateWebhook: (id: string, payload: { events: string[] }) => request("PATCH", `/webhooks/${enc(id)}`, payload),

    /**
     * POST /accounts/{account}/conversations/{fan}/messages. The Idempotency-Key is the outbox id and is reused on every retry.
     * shortcut: OFMAPI's answer to a send and whether it honours the key are NOT verified yet (the first real send is a planned,
     * consented test), so anything that is not a clear success or a clear permanent refusal is "unknown": never resent by itself.
     */
    async sendMessage(account: string, userId: string, text: string, idempotencyKey: string, extra: { media?: string[]; price?: number } = {}): Promise<SendResult> {
      let r: ApiResult;
      try {
        r = await request("POST", `/accounts/${enc(account)}/conversations/${enc(userId)}/messages`, { ...(text ? { text } : {}), ...(extra.media?.length ? { media: extra.media.map(Number) } : {}), ...(extra.price ? { price: extra.price } : {}) }, { "Idempotency-Key": idempotencyKey });
      } catch (err) {
        return { kind: "unknown", error: `network: ${String(err)}` }; // may or may not have reached OnlyFans
      }
      if (r.ok) {
        const id = r.body?.id ?? r.body?.message?.id ?? r.body?.queueId;
        return { kind: "sent", messageId: id != null ? String(id) : null };
      }
      if (r.status === 429) return { kind: "retry", error: "rate limited", retryAfterMs: Math.max(r.retryAfterMs, 30_000) };
      if (r.status === 400 || r.status === 401 || r.status === 403 || r.status === 404 || r.status === 422) return { kind: "failed", error: `HTTP ${r.status} ${apiMessage(r)}` };
      return { kind: "unknown", error: `HTTP ${r.status} ${apiMessage(r)}`.trim() };
    },
    /** One message to many fans: `{ text, media, price, previewMediaIds, tagUsers, recipients, scheduleAt }` -> `{ id, queueId }`. Never repeated here: a lost answer may still have gone out. The mass call refuses fewer than 2 fans, so one fan gets it as a message of his own. */
    massMessage: (account: string, { recipients, ...message }: { recipients: number[]; [field: string]: unknown }, idempotencyKey: string) => recipients.length === 1
      ? request("POST", `/accounts/${enc(account)}/conversations/${recipients[0]}/messages`, message, { "Idempotency-Key": idempotencyKey })
      : request("POST", `/accounts/${enc(account)}/mass-messages`, { ...message, recipients }, { "Idempotency-Key": idempotencyKey }, 100_000),
    /** Cancels a scheduled mass message: `{ success }`. Only before it is sent: afterwards the same call may delete its statistics instead. */
    cancelMassMessage: (account: string, queueId: string) => request("DELETE", `/accounts/${enc(account)}/messages-queue/${enc(queueId)}`),
  };
}
