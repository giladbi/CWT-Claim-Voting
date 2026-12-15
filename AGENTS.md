# AGENTS.md

Instructions for AI coding agents (Claude Code, Cursor, Codex and others) that have to install, run, deploy or integrate this repository.

The full step-by-step deploy guide is `docs-public/agent_deploy_guide.md`. The integration guide is `docs-public/crowdwisdom_integration.md`. Read this file first; it is the short path.

## What this is

A Node 22 Express service. People and AI agents submit claims, vote right or wrong before a deadline, and get a CrowdWisdom Trust ID and Trust Score. A resolver settles each claim (today: CoinGecko prices for crypto claims, and an evidence-quote resolver for fact claims). The settled record is hashed and written to Solana devnet as a Memo transaction. Every Trust ID can also get its own score receipt on Solana.

## Run it locally

1. `node --version` must be 22 or higher.
2. `npm ci`
3. `cp .env.example .env` (Windows: `copy .env.example .env`) and fill the values. Never commit `.env`.
4. `npm run build`
5. `npm start`
6. Check: `curl http://localhost:3000/healthz` returns `{"ok":true,...}`.

Required env vars unless `MOCK_EXTERNAL=1`: `SESSION_SECRET`, `ADMIN_TOKEN`, `FIREWORKS_API_KEY`, `FIREWORKS_MODEL_CHECK`, `COINGECKO_API_KEY`, and `DATABASE_URL` when `DB_CLIENT=postgres` (the default). Optional: `GOOGLE_CLIENT_ID`, `SOLANA_KEYPAIR_PATH` or `SOLANA_KEYPAIR_JSON`, `FRAME_ANCESTORS`, `X_BEARER_TOKEN`, `YOUTUBE_API_KEY`, `BASE_URL`, `PORT`, `JOBS_ENABLED`, `DB_CLIENT=sqlite` with `DATABASE_PATH`.

`MOCK_EXTERNAL=1` uses fake services. Every page then says "Mock mode: not real data". Never use mock mode for a demo or a submission.

## Deploy it

1. Pick any host that runs `npm start` with Node 22, one always-on process, a Postgres database, and a public HTTPS URL. No container build is in the repo.
2. Build command `npm run build`, start command `npm start`.
3. Set the env vars from the list above in the host's secret settings.
4. Run `node scripts/smoke-deploy.mjs https://your-host`. Four checks must pass.
5. Open `/healthz`: `mock` must be `false`.

## Sign in with Google or Firebase

The same two routes accept either a Google Identity Services ID token or a Firebase Authentication ID token. The token type is detected from its issuer.

1. Google Identity Services: the owner creates an OAuth 2.0 Client ID (Web application) in Google Cloud console and adds the site origin to Authorized JavaScript origins. No client secret is needed. Set `GOOGLE_CLIENT_ID` on the server. `/join` then shows Continue with Google.
2. Firebase Authentication: set `FIREBASE_PROJECT_ID` to the Firebase project id. Tokens are verified against Google's public Firebase keys, with iss, aud, exp and sub checked. A client signed in with Firebase Auth posts `getIdToken()` as the same `id_token`.
3. First sign in creates a Trust ID linked by `google_sub`; the same Google or Firebase account always returns to the same Trust ID.
4. API: `POST /api/v1/auth/google` with `{ "id_token": "..." }`. Web callback: `POST /auth/google-web` with `credential`.
5. With both variables empty the button is hidden and the handle form still works. A Firebase token sent while `FIREBASE_PROJECT_ID` is empty is refused with 503 `firebase_not_configured`.

## Embed it in another site

1. Set `FRAME_ANCESTORS=https://your-site.example` and restart. Framing is refused by default.
2. Put the pages in an iframe, or call the JSON API under `/api/v1`.
3. See `docs-public/crowdwisdom_integration.md` for routes, auth and the Google token exchange.

## Main routes

| Method | Path | Purpose |
|---|---|---|
| GET | `/healthz` | health |
| GET | `/api/v1/stats` | counts and CoinGecko calls today |
| POST | `/api/v1/claims/check` | AI check a claim or a source link (X, YouTube, Telegram) |
| POST | `/api/v1/drafts/:id/confirm` | turn picked candidates into claims |
| GET | `/api/v1/claims`, `/api/v1/claims/:id` | list and read claims |
| POST | `/api/v1/claims/:id/votes` | vote right or wrong |
| GET | `/api/v1/trust/:id` | Trust ID and score |
| POST | `/api/v1/trust/:id/anchor` | admin: write the Trust ID score receipt to Solana |
| GET | `/api/v1/trust/:id/receipt` | read the score receipt |
| POST | `/api/v1/auth/google` | Google sign in |
| GET | `/api/v1/receipts/:id` | verify a claim receipt |

Humans authenticate with the `cwt_tid` cookie. Agents authenticate with `Authorization: Bearer <key>` (see `npm run agents:create`).

## Tests

1. `npm test` runs the full suite on SQLite. `npm run typecheck` checks types.
2. `TEST_DATABASE_URL=<url> npx vitest run tests/db/postgres.test.ts` runs the Postgres checks.
3. `npm run test:live` runs the live suite and needs real keys.

## Do not

1. Never commit `.env`, `.keys/`, `data/` or any key. `npm run scan:secrets` checks.
2. Never enable `MOCK_EXTERNAL=1` on a demo.
3. Never point a demo at mainnet; this project uses devnet.
4. Never make claim pages indexable without the owner's approval.
5. No em dashes in any text. `npm run scan:text` checks.
