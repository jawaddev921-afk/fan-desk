# Fan Desk

A multi-user web app. Each user signs up, pastes their own **OFMAPI key** (ofmapi.com), and manages their OnlyFans
messages in one place: an inbox, an AI writer called **Jazz** that drafts replies in the creator's voice (a person approves
each one), fan scoring, a team with roles, and a hand-off to a person as soon as a fan pays.

## How it works

```
user logs in → pastes OFMAPI key → we validate it, store it AES-256-GCM encrypted, import their accounts
                                   → register a per-user webhook at OFMAPI (without it, a poll finds new messages within about a minute)

fan message ─► POST /api/webhooks/ofmapi/<user token>   (HMAC-checked, de-duplicated, tenant-checked)
            ─► worker: AI decides intent / reply / needs_human
                 ├─ needs_human, tip, PPV purchase, big spender, creator replied in OnlyFans → a person
                 ├─ price not on the menu, reply too long                                    → held as a draft
                 └─ otherwise: draft (a person approves) or auto-send (Idempotency-Key per message)
```

Safety rules enforced in code (not just in the prompt):
- A fan who sincerely asks whether this is a bot is handed to a person; Jazz never answers that question itself.
- The AI is OFF for every new account until the owner turns it on; the default send mode is **draft**.
- A fan who tips / buys a PPV is handed to a person and the AI stops replying to them.
- Auto mode still holds back any reply that quotes a price not on the menu.
- At most 8 AI replies per fan per hour (a setting), then a person takes over. Messages older than 12h are never auto-answered.
- Sends use one `Idempotency-Key` per message; an unclear result is shown as `unknown` and never resent automatically.

Security:
- Passwords: scrypt. Sessions: random token, only its hash is stored; cookie is HttpOnly + SameSite=Lax (+ Secure on https).
- OFMAPI keys and webhook secrets: AES-256-GCM with `APP_SECRET`. The key is never sent back to the browser.
- Every API route checks that the account belongs to the logged-in user; webhooks for accounts the token owner
  does not own are ignored.
- CSRF: state-changing requests need the `X-Requested-With` header and a same-origin `Origin`. Strict nonce-based CSP, no inline scripts or styles.
- Login/sign-up are rate limited (in the database). Sign-up needs a consent checkbox and a password of 10+ characters that is not a common password.
- Email verification and "forgot password" use a 6-digit code by email; they need `RESEND_API_KEY`.

## Run it

Needs Node 24+.

```bash
npm install
cp .env.example .env        # then fill it in (APP_SECRET: openssl rand -hex 32)
npm run dev                 # http://localhost:3000   (development)
npm run build && npm start  # the same app as it ships (production)
```

- **Back up `APP_SECRET`.** Without it, saved keys cannot be decrypted.
- Drafts are written with the user's own Venice or OpenRouter key (Jazz tab). For free local tests set `AI_PROVIDER=ollama`.
- Webhooks need a public **HTTPS** address: set `PUBLIC_URL` (for local tests: `cloudflared tunnel --url http://localhost:3000`),
  then press *Register webhook* on the Connection page. Webhooks need an OFMAPI plan that includes them.
  The endpoint is `{PUBLIC_URL}/api/webhooks/ofmapi/<token>`.
- After you have created your users, set `ALLOW_SIGNUP=false`.
- The AI worker starts inside a self-hosted server. On Vercel it does not: run `npm run worker` somewhere (we use Railway); the hourly cron is only a backup. Run one worker: the safe import pace is kept per process. Behind a reverse proxy set `TRUST_PROXY=true`, otherwise all
  visitors share one rate-limit bucket (Next.js route handlers do not see the client address). Never expose the plain-HTTP port to the internet.

## Try it without any keys

```bash
npm run demo     # http://localhost:3300   demo@example.com / demo-password-123
```
Runs the real app (Next dev server) against a fake OFMAPI and a fake AI, seeded with a few fans. `npm run demo -- --prod` runs a production build.

## Tests

```bash
npm test         # tests/unit + tests/e2e: the e2e builds the app and runs it with `next start` against a fake OFMAPI + fake Ollama
npm run check    # typecheck + architecture boundaries (docs/adr/0001, docs/adr/0002)
```

## Limits (v1)

- Postgres via `DATABASE_URL` (`npm run db:dev` locally).
- AI cost is paid by whoever owns the Venice or OpenRouter key a user adds in the Jazz tab. Per-account usage is shown in Assistant settings.
- Not built yet: sending Super Mass messages, Flows on real chats, commission calculation, billing for your own customers.
- Check OnlyFans' current terms on AI and automation before using auto mode; the risk sits with the creator's account.
