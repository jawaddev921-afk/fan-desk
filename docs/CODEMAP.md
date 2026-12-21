# Fan Desk: code ka naqsha (pehle yeh padhein)

Yeh guide `src/` ki asli files padh kar likhi gayi hai. Iska maqsad: project kya karta hai, file kahan hai, aur code kya karta hai.
Detail ke liye `CLAUDE.md` (rules) aur `README.md` dekhein.

## 1. Project kya karta hai (ek paragraph)

Ek creator ke OnlyFans chats ko ek jagah dikhata hai. OFMAPI (provider) se chats aur messages aate hain. **Jazz** (AI) har naye fan message ka jawab
creator ki awaaz mein **draft** karta hai, aur ek insaan approve karta hai. Creator tab mein Bio, Train, Products, Bump messages aur Scripts set hote hain;
Jazz inhi se likhta hai. "Try Jazz" ek simulator hai jahan bina real fan ke Jazz ko test kar sakte hain.

Tech: Next.js 16 (App Router) + React 19 + TypeScript, Postgres (Supabase), Venice AI (explicit chats ke liye), free Groq demo (sirf Try Jazz), Vercel par deploy.

## 2. Bade folders

| Folder | Kaam |
|---|---|
| `src/app/` | Sirf Next: pages (`(auth)`, `(dashboard)`) aur API (`app/api/**/route.ts`). Route files patli hoti hain: `export const POST = route(handler)`. |
| `src/features/` | **Asli code yahan hai.** 6 features, har ek ke andar same files (neeche). |
| `src/lib/` | Server ki buniyad: `db.ts` (Postgres), `config.ts` (env), `crypto.ts` (keys encrypt), `http.ts`, `events.ts` (feature-to-feature message bus), `integrations/` (ofmapi.ts, venice.ts). |
| `src/lib/client/` | Browser ke helpers: `api.ts`, `client.tsx`, `format.ts`. |
| `src/components/common/` | Chhote UI parts: Select, Modal, Avatar, icons. |
| `src/config/` | Static settings: `ai.ts` (AI ka naam "Jazz", Venice models), `navigation.ts`. |
| `migrations/` | Database ki tabdeeliyan, `001_...` se `016_...` tak. Chali hui file kabhi edit nahi karte, nayi file banate hain. |
| `tests/` | `unit/` (har feature ke tests), `e2e/` (poori app ka test), `support/` (fake servers). |
| `scripts/` | `check-boundaries.ts` (architecture ke rules ki jaanch). |

Root par: `src/proxy.ts` (login redirect + CSP), `src/instrumentation*.ts` (server start par worker chalata hai).

## 3. Har feature ke andar kya hota hai

Har feature `src/features/<naam>/` mein same shakal:

| File | Kaam |
|---|---|
| `handlers.ts` | API endpoints (plain functions). |
| `service.ts` | Logic (faisle, kaam). |
| `queries.ts` | **Saari SQL yahan**, aur kahin nahi. |
| `schema.ts` | Pure rules aur request validation (browser mein bhi chal sakti hai). |
| `types.ts` | API jo shakal bhejti hai. |
| `components/` | React screens (browser). |

Feature ka tartib (neeche wala upar wale ko import nahi kar sakta, ulta nahi): `auth` → `accounts` → `inbox` → `library` → `creator` → `assistant`.
Browser code kabhi server code (`service/queries/handlers`) import nahi karta. `npm run check` yeh rules jaanchta hai.

| Feature | Kya sambhalta hai | Sab se zaroori files |
|---|---|---|
| `auth` | Signup, login, sessions, rate limit | `service.ts`, `components/AuthForm.tsx` |
| `accounts` | OFMAPI key, creator accounts, settings, **Venice key**, `useSession` | `service.ts` (`apiFor`, `requireAccount`, `setAiKey`, `aiClientFor`), `components/session.tsx` |
| `inbox` | Fans, messages, scoring, sync, webhook, polling | `service.ts` (499 lines) |
| `library` | Saved messages (folders, `{name}`) | `service.ts`, `components/LibraryView.tsx` |
| `creator` | Bio, Train, Products, Bumps, Scripts, Fan lists, Try Jazz screen | `schema.ts` (793 lines: writer ka context), `service.ts`, `components/autopilot.ts`, `TryWriter.tsx`, `BioTab.tsx`, `TrainPanel.tsx` |
| `assistant` | AI model call, jawab ka pipeline, outbox, worker | `service.ts` (450 lines) |

## 4. Ek fan ka message shuru se aakhir tak

```
Fan OnlyFans par likhta hai
   │
   ▼
[OFMAPI] ──webhook──▶ POST /api/webhooks/ofmapi/<token>      (inbox/service.ts: handleWebhook)
   │  ya har minute poll: runInboxPolls (inbox/service.ts)  ← webhook na bhi aaye to message aa jata hai
   ▼
Message DB mein save, fan ka score (scoreOf/rescore)        (inbox)
   │  bus.emit("fan:message")
   ▼
assistant: scheduleReply  (kuch second ruk kar, taake fan ke poore messages ek saath padhe jayen)
   │
   ▼  har minute /api/cron/tick → runWorkerTick  (assistant/service.ts)
processReplyJob(account, fan):
   1. AI off ya fan "human" mode mein? → ruk jao
   2. targetingVerdict: creator ke "kis ko jawab dena hai" rules
   3. refreshConversation: taza chat parh lo
   4. asksForFacts / isBotQuestion → seedha insaan ko (model call nahi)
   5. writerContext → Bio + Train + products se prompt ka matn banta hai   (creator/schema.ts: buildWriterContext)
   6. decideReply → Venice se JSON jawab (reply, needs_human, bio_field)   (assistant/service.ts)
   7. polishReply → lowercase, emojis, lambai theek
   8. Safety: menu mein na hone wali price? bohat lamba? → "hold"
   9. Outbox mein draft ban jata hai
   ▼
Insaan approve karta hai (POST /api/outbox/<id>/approve)
   ▼
deliver → OFMAPI ko send (idempotency key ke saath; "unknown" kabhi dobara nahi bheja jata)
```

Fan "human" mode mein tab jata hai jab: tip, PPV purchase, bada spender, creator ne khud OnlyFans mein jawab diya, ya AI ne `needs_human` kaha.

**Cron:** Vercel par `pg_cron` har minute `/api/cron/tick` (secret ke saath) chalata hai. Wo 4 kaam saath karta hai: `runWorkerTick` (jawab + send), `runSyncSteps` (pehla import), `runInboxPolls`, `runListSyncs`. Har ghante purana data saaf. Local mein yahi kaam har second ka loop karta hai (`startAssistant`).

## 5. Jazz ka dimagh (AI)

- Model: `lib/integrations/venice.ts` (OpenAI-jaisa client). User ki apni Venice key `ai_keys` table mein encrypted. Key na ho to Try Jazz free Groq demo par, real chats mein kuch nahi likhta.
- `creator/schema.ts` → `buildWriterContext`: Bio ke facts (`[key]` ke saath), Train ke jawab, updates, products. Sawal se match karke rank karta hai.
- `assistant/service.ts` → `decideReply`: model call + guards (galat jawab par dobara koshish, fact fallback), `previewReply` = Try Jazz.
- `creator/components/autopilot.ts`: **Try Jazz simulator**, jo **browser mein chalta hai** (isliye deploy ke baad hard refresh). Scripts, bumps, tips, product bhejna yahan hai.
- Rules jo kabhi nahi tootte: AI default OFF, default mode draft, Jazz creator ke baare mein cheezein invent nahi karta, "kya tum bot ho?" par insaan. Auto-send abhi covered nahi.

## 6. Pages aur unke kaam

| URL | File | Kya hai |
|---|---|---|
| `/inbox`, `/inbox/<fanId>` | `app/(dashboard)/inbox/...` | Fans ki list aur khula hua chat |
| `/creator` | `features/creator/components/CreatorScreen.tsx` | Bio, Train, Products, Bumps, Scripts, Try Jazz |
| `/communications/*` | `app/(dashboard)/communications/` | Fan Lists, Scripts, Message Library; baqi (Flows, Expired Fans, Super Mass) sirf dikhawa |
| `/assistant` | `app/(dashboard)/assistant/` | Jazz ka tab: Venice key (`AiEngineCard`), usage |
| `/connection` | `app/(dashboard)/connection/` | OFMAPI key aur accounts |
| `/login`, `/signup` | `app/(auth)/` | Login aur OTP signup |
| `/request/<token>` | `app/request/` | Creator ke liye public link, sirf Bio bharne ke liye |

## 7. Database

`lib/db.ts`: Postgres pool, pehli query par migrations (advisory lock ke andar). Sab queries `db.all/one/run(sql, [params])`, `?` placeholders. Har table par row level security on.
Kuch table: users, sessions, accounts, fans, messages, outbox, `creator_bio`, `creator_items` (products/bumps/scripts sab ek table mein, `kind` + JSON), `ai_keys`, `rate_limits`.

## 8. Kahan se shuru karein (is tartib mein)

1. `src/features/assistant/service.ts`: `processReplyJob` (upar ka flow ek jagah).
2. `src/features/creator/schema.ts`: `buildWriterContext`, `polishReply`.
3. `src/features/inbox/service.ts`: `handleWebhook`, `runInboxPolls`.
4. `src/app/api/_lib/wrap.ts`: `route()`; har endpoint yahin se guzarta hai (CSRF, login).
5. `src/features/accounts/components/session.tsx`: `useSession`, har screen isi ko use karti hai.
6. `src/features/creator/components/autopilot.ts`: Try Jazz simulator.

## 9. Kuch cheezein jo confuse karti hain

- `service.ts` / `queries.ts` / `handlers.ts` har feature mein hain, isliye 6 jagah same naam. Ye jaan-boojh kar hai (har role ka ek naam).
- `src/app/api/**` mein bohat chhoti files hain (3-4 lines): har ek sirf ek handler ko route se jorti hai.
- `creator/schema.ts` naam "schema" hai par asal mein writer ke rules aur text-cleanup ka bara hissa hai.
- Provider ka purana naam Fans API kahin kahin likha hai; ab OFMAPI hai (`lib/integrations/ofmapi.ts`).
- `CLAUDE.md` mein purani maloomat ka kuch hissa bhi hai (jaise Fans API wale facts); asli code ko ahmiyat dein.
