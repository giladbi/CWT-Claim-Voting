# Agent deploy guide

**Date:** 2026-12-15
**Audience:** an AI coding agent (Claude Code, Cursor, Codex) that has to deploy this service without asking questions.
**Rule for the agent:** every command below is checked against the repository. If a file named here is missing, stop and read the note in that step instead of inventing it.
**This project deploys as plain Node on a normal host.** There is no container build in the repository. If a step seems to want one, the step is wrong.

## 0. The short version

For a host that has Node 22 and a Postgres database. Run from the repository root.

```bash
npm ci
cp .env.example .env      # Windows: copy .env.example .env
# fill in the values from section 5, then:
npm run build
npm start
curl http://localhost:3000/healthz
```

Expected answer from the last line: `{"ok":true,...}`. Then run the post deploy checks in section 7. Everything else in this file explains each line and what to do when one fails.

## 1. What the service is

This is a Node 22 Express service that lets people and AI agents take a free Right or Wrong position on a claim before the outcome is known. A resolver settles each claim (CoinGecko prices, or an evidence-quote fact resolver), every participant's Trust ID moves, and the full result is hashed and written to Solana as a Memo transaction. It serves HTML pages to browsers and a JSON API under `/api/v1` from one always-on process with Postgres (or SQLite) and two background jobs.

## 2. How to pick a host

Any host that satisfies all five rows below will run this app. Nothing about the app is host specific beyond that.

| # | Need | Detail |
|---|---|---|
| 1 | Node 22 | `package.json` sets `"node": ">=22"`; `better-sqlite3` ships prebuilt binaries for it |
| 2 | Runs `npm start` | the start command is `node dist/server.js` after `npm run build`; any VM, VPS, long running containerless PaaS or bare machine works |
| 3 | A database | default is Postgres: set `DATABASE_URL`. Or set `DB_CLIENT=sqlite` and give `DATABASE_PATH` a persistent disk, because SQLite on an ephemeral filesystem loses every claim on restart |
| 4 | One always-on process | the settlement and anchor jobs run on intervals inside the same process; serverless hosts that freeze idle instances are a bad fit |
| 5 | Outbound HTTPS and a public HTTPS URL | outbound to Fireworks, CoinGecko and the Solana RPC; inbound so judges can open the pages |

## 3. Prerequisites

| # | Need | Detail |
|---|---|---|
| 1 | Node 22 | the only prerequisite. Verify with `node --version` |
| 2 | npm | comes with Node; the lockfile is `package-lock.json` |
| 3 | A Solana keypair | needed for anchoring; `npm run solana:keygen` makes one, `npm run solana:airdrop` funds it on devnet |
| 4 | The env vars | see section 5; five are required unless mock mode is on |

## 4. Install and run

Run these in order from the repository root.

1. `npm ci`
2. Provide the environment variables: either set them in the host's settings (the preferred way on a PaaS), or create a `.env` file next to `package.json` (`cp .env.example .env`, Windows: `copy .env.example .env`) and fill the values from section 5. The app reads `.env` if present, then the process environment, and the process environment wins. Do not commit `.env`.
3. `npm run build` (runs `tsc -p tsconfig.json` and copies `src/db/schema.sql` into `dist/db/schema.sql`)
4. `npm start` (runs `node dist/server.js`)
5. Health check: `GET /healthz` should answer `200` with JSON `{ "ok": true, "version": "...", "mock": false, "cluster": "devnet" }`.

For development use `npm run dev` instead (tsx watch, reloads on change). Tests: `npm test`.

Mock mode (no real keys, fakes for Fireworks, CoinGecko and Solana): set `MOCK_EXTERNAL=1`. Every page then shows "Mock mode: not real data". This is for local testing only, never for a demo (see section 9).

## 5. Environment variables

Source: `src/config.ts`. Read from `.env` if present, then the process environment (the process environment wins).

| # | Name | Required | What it is | Example (not a real secret) |
|---|---|---|---|---|
| 1 | `PORT` | optional | HTTP listen port; default `3000` | `3000` |
| 2 | `BASE_URL` | optional | Public base URL used to build claim links and the cookie `Secure` flag; default `http://localhost:3000`; trailing slashes stripped | `https://claims.example.com` |
| 3 | `DB_CLIENT` | optional | `postgres` (default) or `sqlite` | `postgres` |
| 3b | `DATABASE_URL` | required when `DB_CLIENT=postgres` | Postgres connection string | `postgres://user:pass@host:5432/cwt` |
| 3c | `DATABASE_PATH` | optional, sqlite only | SQLite file path; default `./data/app.db`; must sit on a persistent disk | `/data/app.db` |
| 4 | `SESSION_SECRET` | required | HMAC secret that signs the Trust ID cookie; any long random string | `change-me-please-32-chars-minimum` |
| 5 | `ADMIN_TOKEN` | required | Token for the `/admin` page | `adm_9f3c2a7b1e4d` |
| 6 | `FIREWORKS_API_KEY` | required unless mock | Fireworks platform key (not the Nexus key) for the AI claim check | `fw_example_not_a_real_key` |
| 7 | `FIREWORKS_BASE_URL` | optional | Fireworks inference base URL; default `https://api.fireworks.ai/inference/v1` | `https://api.fireworks.ai/inference/v1` |
| 8 | `FIREWORKS_MODEL_CHECK` | required unless mock | The model id used by the checker | `deepseek-v4p1-flash-1214` |
| 9 | `FIREWORKS_MODEL_CHECK_B` | optional | Second checker model id; empty means unused | `""` |
| 10 | `COINGECKO_API_KEY` | required unless mock | CoinGecko API key (demo or pro) | `CG-example-not-a-real-key` |
| 11 | `COINGECKO_KEY_TYPE` | optional | `demo` or `pro`; default `demo`; any other value fails config load | `demo` |
| 12 | `X_BEARER_TOKEN` | optional | X API v2 bearer token; without it the public oEmbed endpoint is used | `""` |
| 13 | `YOUTUBE_API_KEY` | optional | YouTube Data API key for the video description and captions; without it a video source is its title only | `""` |
| 14 | `SOLANA_CLUSTER` | optional | `devnet` or `mainnet-beta`; default `devnet` | `devnet` |
| 15 | `SOLANA_RPC_URL` | optional | Solana RPC endpoint; default `https://api.devnet.solana.com` | `https://api.devnet.solana.com` |
| 16 | `SOLANA_KEYPAIR_PATH` | optional | Path to the anchor keypair JSON; default `./.keys/anchor-devnet.json`; needed for anchoring to work unless `SOLANA_KEYPAIR_JSON` is set | `/keys/anchor-devnet.json` |
| 17 | `SOLANA_KEYPAIR_JSON` | optional | The keypair as a JSON array, for hosts that inject secrets as env vars instead of a file on disk. Leave `SOLANA_KEYPAIR_PATH` empty when you use it | `[12,34,...]` |
| 18 | `FRAME_ANCESTORS` | optional | Comma separated hosts allowed to embed the pages in an iframe. Empty means framing is refused | `https://crowdwisdom.tech` |
| 19 | `MOCK_EXTERNAL` | optional | `1` runs on fakes and drops the Fireworks/CoinGecko requirement; default `0` | `0` |
| 20 | `JOBS_ENABLED` | optional | `1` runs the settlement job every 120s and the anchor job every 60s in-process; default `1` | `1` |

Notes:

1. `loadConfig` throws on a missing required variable and names the variable, never its value.
2. `SOLANA_KEYPAIR_PATH` is not checked at startup; anchoring fails later if the file is absent or unfunded.
3. `FRAME_ANCESTORS` is only meaningful on the demo host if the submission needs the pages embedded elsewhere; leaving it empty is safe.

## 6. The Solana keypair

The anchor job pays for a Memo transaction with this keypair, so it must exist and hold devnet SOL. Two ways to provide it, pick one:

| # | Way | How |
|---|---|---|
| 1 | File on disk | put the keypair JSON anywhere on the host's persistent disk, set `SOLANA_KEYPAIR_PATH` to its full path, leave `SOLANA_KEYPAIR_JSON` empty. To make a new one: `npm run solana:keygen`, then fund it: `npm run solana:airdrop` (the RPC faucet can be closed; `docs/2026-12-15_devnet_sol_faucet_notes.md` records faucets that worked) |
| 2 | Env var | set `SOLANA_KEYPAIR_JSON` to the whole keypair as a JSON array (`[12,34,...]`) in the host's secret store, and leave `SOLANA_KEYPAIR_PATH` empty. The value is read by `src/config.ts` and passed to the anchor in `src/server.ts` |

Do not bake the keypair into the repository or any artifact of the deploy. `.keys/` is git-ignored and must stay that way.

## 7. Post deploy checks

Run the smoke script first:

1. `node scripts/smoke-deploy.mjs https://your-host` (the script takes the base URL as its only argument, prints one line per check, and exits 1 on the first failure). Expected: 4 of 4 checks pass, exit 0.

Then these checks by hand:

1. `GET /healthz` returns `200` and `"mock": false`.
2. `GET /` returns the home page with no "Mock mode: not real data" banner.
3. Submit a claim: open `/join`, pick a handle, then `/submit`, paste a claim, confirm the wording and rule on `/draft/:id`, which creates an open claim at `/c/:id`.
4. Confirm the claim: the draft confirm step above is the confirmation; the rule is now locked.
5. Vote: on `/c/:id`, take Right or Wrong. The tally and the "crowd at your vote" split should update.
6. Read the receipt page: after settlement (wait for the settle job, or run it from `/admin` with the admin token), open `/verify/:receipt-id`. Expect "Hash matches" and a Solana explorer link.
7. Restart the host, then reopen the claim. It must still be there, which proves `DATABASE_PATH` sits on a persistent disk.

## 8. Troubleshooting

| # | Error message | What it means | What to do |
|---|---|---|---|
| 1 | `Missing required environment variable: SESSION_SECRET` (or `ADMIN_TOKEN`, `FIREWORKS_API_KEY`, `FIREWORKS_MODEL_CHECK`, `COINGECKO_API_KEY`) | a required variable is empty and `MOCK_EXTERNAL` is not `1` | set the named variable on the host and restart |
| 2 | `COINGECKO_KEY_TYPE must be demo or pro` | the value is neither | set it to `demo` or `pro` |
| 3 | `SOLANA_CLUSTER must be devnet or mainnet-beta` | the value is neither | set it to `devnet` or `mainnet-beta` |
| 4 | `PORT must be a whole number between 1 and 65535` | `PORT` is not a valid port | set a valid port, or let the host inject one |
| 5 | Health check `mock: true` on a real deploy | `MOCK_EXTERNAL=1` is set | set `MOCK_EXTERNAL=0` and restart |
| 6 | Claims vanish after a restart | `DATABASE_PATH` is on an ephemeral filesystem | move the SQLite file to a persistent disk and set `DATABASE_PATH` to it |
| 7 | Receipt stays `pending` or `failed` in `/admin` | the anchor keypair is missing or unfunded, or the RPC is unreachable | check `SOLANA_KEYPAIR_PATH` or `SOLANA_KEYPAIR_JSON`, fund the wallet with `npm run solana:airdrop`, check `SOLANA_RPC_URL`, then retry from `/admin` |
| 8 | Links or cookies point at the wrong host | `BASE_URL` is wrong | set `BASE_URL` to the public HTTPS URL with no trailing slash |
| 9 | Claim check answers `502` or "The check is not available right now" | Fireworks is unreachable or the key/model is wrong | check `FIREWORKS_API_KEY`, `FIREWORKS_BASE_URL`, `FIREWORKS_MODEL_CHECK` |
| 10 | `npm run build` fails on `better-sqlite3` | the Node version is not 22 and no prebuilt binary matched | install Node 22, delete `node_modules`, run `npm ci` again |

## 9. Do not

1. Do not put keys in the repo. `.env`, `.keys/` and `data/` are git-ignored and must stay that way; never commit a keypair, an API key or the database.
2. Do not run with `MOCK_EXTERNAL=1` for a demo. Mock mode uses fake data and every page says "Mock mode: not real data".
3. Do not point `BASE_URL` at the wrong host. It builds claim links and sets the cookie `Secure` flag; a wrong value breaks links and cookie security.
4. Do not put `DATABASE_PATH` on an ephemeral filesystem. SQLite there loses every claim on restart.
5. Do not enable indexing of claim pages without the owner's approval. Every page is `noindex` by default; an admin turns on `indexable` per claim, capped at 20.

## Sign in with Google or Firebase

Every person can get a CrowdWisdom Trust ID either from a handle or from their Google account. A Google account is linked by `google_sub`, so the same account always lands on the same Trust ID.

### One time setup, done by the owner

1. Google Cloud console, APIs and Services, Credentials: create an OAuth 2.0 Client ID of type **Web application**. No client secret is needed for this flow.
2. Add the site origin under **Authorized JavaScript origins**: your `BASE_URL` value, for example `https://your-domain.example`. Add `http://localhost:3000` for local testing. No redirect URI is needed.
3. Configure the OAuth consent screen: app name and support email, and either publish it or add test users.
4. Set `GOOGLE_CLIENT_ID=<the client id>` on the server and restart.

### What the app does

| # | Piece | Behaviour |
|---|---|---|
| 1 | `/join` | with `GOOGLE_CLIENT_ID` set, the page shows **Continue with Google** above the handle form. With it empty, the button is hidden and the page says Google sign in is not configured |
| 2 | `POST /auth/google-web` | form fields `credential` (the Google ID token) and `next`. Verifies the token, sets the session cookie, redirects to a same-site path |
| 3 | `POST /api/v1/auth/google` | body `{ "id_token": "..." }` for agents and API clients. Returns `{ trust: { id, handle, kind, google_sub } }` and sets the cookie |
| 4 | `POST /api/v1/trust/:id/link-google` | links an existing Trust ID to a Google account. Same-Trust-ID cookie or admin token. 409 when that google_sub is already linked |

### Verification rules

1. The token is checked against `https://oauth2.googleapis.com/tokeninfo?id_token=<token>`.
2. The token's `aud` must equal `GOOGLE_CLIENT_ID` when that is set.
3. `email_verified` must be true, and the token must not be expired.
4. The token is never logged and never appears in an error message.
5. Only `google_sub` and the handle are stored. No email, no password.

### First sign in

1. An existing `google_sub` signs that Trust ID in.
2. Otherwise a new person Trust ID is created, with a handle from the email name: `alice`, then `alice2` on a collision.
3. The Trust ID can then get a score receipt on Solana with `POST /api/v1/trust/:id/anchor`.

### Firebase Authentication tokens

crowdwisdom.tech and other sites use Firebase Auth. The same routes accept a Firebase ID token:

1. Set `FIREBASE_PROJECT_ID` to the Firebase project id (Firebase console, Project settings, General).
2. The token is an RS256 JWT. It is checked against Google's public keys at `https://www.googleapis.com/service_accounts/v1/jwk/securetoken@system.gserviceaccount.com` (cached one hour), then iss, aud, exp and sub are checked.
3. In Firebase console: enable the Google provider under Authentication, Sign-in method, and add the embedding site domain under Authentication, Settings, Authorized domains.
4. The client posts `getIdToken()` to `POST /api/v1/auth/google` as `id_token`, or to `POST /auth/google-web` as `credential`.
5. With `FIREBASE_PROJECT_ID` empty a Firebase token is refused with 503 `firebase_not_configured`. Google Identity Services tokens still work through `GOOGLE_CLIENT_ID`.

### Notes for the operator

1. Serve HTTPS in production, and keep `BASE_URL` equal to the public origin.
2. If the pages are embedded with `FRAME_ANCESTORS`, test the button inside the iframe; Google can refuse to show it there.
3. The handle form still works when Google is not configured.
