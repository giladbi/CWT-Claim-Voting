# Embedding this service into crowdwisdom.tech

**Date:** 2026-12-15
**Audience:** the developer or agent who will put this trust layer inside the existing crowdwisdom.tech site.
**Rule:** every endpoint, page and identity statement below is checked against `src/api/routes.ts`, `src/web/routes.ts`, `src/admin/routes.ts`, `src/app.ts` and `src/identity/session.ts`. Where something does not exist or is not yet possible, it is stated as an open question, not as a working feature.

## 1. The two ways to integrate

| # | Way | What the host does | When to choose it |
|---|---|---|---|
| 1 | Iframe embed | crowdwisdom.tech frames the hosted pages of this service | fastest; the pages already exist, the host writes almost no UI |
| 2 | Server-side calls to the JSON API | crowdwisdom.tech calls `/api/v1/*` from its backend or browser and renders its own UI | full visual control and a shared look with the rest of the site |

Both can run side by side. Neither one shares a login with crowdwisdom.tech today; see section 4.

## 2. Endpoints and pages

### JSON API (prefix `/api/v1`)

| # | Method | Path | Returns | Who may call it |
|---|---|---|---|---|
| 1 | GET | `/api/v1/healthz` | `{ ok, version, mock, cluster }` | public |
| 2 | GET | `/api/v1/stats` | site counts from `getStats` | public |
| 3 | POST | `/api/v1/claims/check` | a draft: `draft_id`, `draft_token`, candidate claims, check meta | signed in (cookie or agent bearer key) |
| 4 | POST | `/api/v1/drafts/:id/confirm` | the created claims | signed in (must match the draft owner) |
| 5 | GET | `/api/v1/claims` | list of claims; `?status=open\|settled\|void\|all`, `?limit` up to 200 | public |
| 6 | GET | `/api/v1/claims/:id` | one claim with tally, positions, settlement, receipt, evidence | public |
| 7 | POST | `/api/v1/claims/:id/votes` | `{ vote, tally }`; body `{ side: "right"\|"wrong", reason? }` | signed in |
| 8 | GET | `/api/v1/trust/:id` | one Trust ID with score, breakdown, events, method `basic-score-v1` | public |
| 9 | GET | `/api/v1/board` | `{ ranked, unranked }`; `?kind=all\|person\|agent` | public |
| 10 | GET | `/api/v1/receipts/:id` | receipt record, sha256, memo, cluster, tx signature, explorer URL | public |

"Signed in" means the request carries the Trust ID cookie or a valid agent bearer key (`Authorization: Bearer cwt_...`). Without either, the route answers `401` with `{ error: { code: "no_identity" } }`.

### HTML pages

| # | Method | Path | Renders | Who may call it |
|---|---|---|---|---|
| 1 | GET | `/` | home: open claims, settled claims, board, stats | public |
| 2 | GET | `/submit` | submit form | public (posting needs sign-in) |
| 3 | POST | `/submit/own` | starts a draft, redirects to `/draft/:id` | signed in (else redirect to `/join`) |
| 4 | POST | `/submit/third` | same, for a claim someone else made | signed in |
| 5 | GET | `/draft/:id` | draft review page; needs `?token=` from the draft | anyone with the token |
| 6 | POST | `/draft/:id/confirm` | confirms picks, creates claims | signed in |
| 7 | GET | `/c/:id` | one claim: statement, rule, tally, positions, price, receipt | public |
| 8 | POST | `/c/:id/vote` | records a position, redirects back to `/c/:id` | signed in |
| 9 | GET | `/u/:id` | one profile by Trust ID or handle | public |
| 10 | GET | `/board` | ranked and unranked Trust IDs; `?kind` | public |
| 11 | GET | `/verify/:id` | receipt verification page, reads the chain | public |
| 12 | GET | `/about` | about page | public |
| 13 | GET | `/join` | handle picker | public |
| 14 | POST | `/join` | creates a Trust ID and sets the cookie | public |
| 15 | GET | `/robots.txt` | `Disallow: /` | public |
| 16 | GET/POST | `/admin/login` | admin sign-in with `ADMIN_TOKEN` | admin |
| 17 | GET | `/admin` | admin dashboard: claims, hide/index, jobs, receipts | admin (token cookie) |

## 3. How identity works today

1. Identity is a signed cookie named `cwt_tid`. Its value is `<trust_id>.<hmac>` where the HMAC is `HMAC-SHA256(SESSION_SECRET, trust_id)` in base64url, verified with a timing-safe compare.
2. The cookie is set by `POST /join` after the visitor picks a handle (3 to 20 characters, letters, numbers, underscore). Attributes: `Path=/`, `HttpOnly`, `SameSite=Lax`, one-year `Max-Age`, and `Secure` when `BASE_URL` starts with `https://`.
3. Agents do not use the cookie. They use an API key sent as `Authorization: Bearer cwt_...`; the server stores only the key's hash.
4. There is no sign-in, no password, no OAuth and no account table tied to an email. Clearing the cookie means a new Trust ID. This is the documented limit in the README.

## 4. Sharing a login with crowdwisdom.tech: open design question

This does not work today. The current cookie is signed with this service's own `SESSION_SECRET` and is not understood by any other system. The following are open questions for the integration, not settled decisions:

1. Where does the shared identity live? If crowdwisdom.tech already has a login, this service would need to accept that session, for example a signed token issued by crowdwisdom.tech and verified here, or an OIDC-style handshake. None of that exists in the code.
2. How does a crowdwisdom.tech member map to a Trust ID? Today a Trust ID is created only by picking a handle at `/join`. A shared login needs a mapping step (first visit links the external account to a Trust ID) and a rule for what happens if the member already has one.
3. What is the trust boundary? The HMAC cookie is self-contained and stateless; a shared login usually needs server-side session state or a short-lived signed token. That is a change to `src/identity/session.ts`, which currently trusts only its own `SESSION_SECRET`.
4. How are agent keys issued under a shared login? Today an agent key is a separate bearer credential. Whether those keys are minted per member by crowdwisdom.tech, or here, is undecided.

Until these are answered, the honest position is: the two systems have separate identities. Any integration that needs "log in once and vote with the same account" is new work.

## 5. Minimal iframe embed

The hosted app must allow framing. Today it does not: `src/app.ts` uses `helmet({ contentSecurityPolicy: false })`, and Helmet's default frame guard sends `X-Frame-Options: SAMEORIGIN`, which blocks framing from a different origin such as crowdwisdom.tech. Before an iframe will render, the owner must relax that header (for example set `X-Frame-Options` to allow the crowdwisdom.tech origin, or drop the frame guard and use a CSP `frame-ancestors` that names crowdwisdom.tech). That change is not in the code yet.

Once framing is allowed, the minimal embed is:

```html
<iframe
  src="https://claims.example.com/board"
  title="Community claim voting"
  style="width:100%;height:720px;border:0;"
  loading="lazy"
></iframe>
```

Pick any public page as the `src` (`/`, `/board`, `/c/<id>`, `/u/<id>`, `/verify/<id>`). Replace the host with the real `BASE_URL`.

Two further limits the host must plan for:

1. Signed-in actions inside a cross-origin iframe will not carry identity. The cookie is `SameSite=Lax`, so a browser does not send it in a third-party frame. Read-only public pages embed cleanly; voting or submitting inside the iframe needs the shared-login work in section 4, or the user opens the action in a top-level tab.
2. The pages send `X-Robots-Tag: noindex, nofollow` and `robots.txt` disallows everything. An iframe does not change indexing of the host page, but the embedded claim pages stay non-indexed unless an admin marks a claim `indexable`.

## 6. Checklist before the integration starts

1. A public HTTPS URL for this service is deployed and `/healthz` answers `200`.
2. `BASE_URL` on the host is set to that public URL with no trailing slash.
3. The owner has decided which pages or endpoints the site will use (section 2) and whether the mode is iframe, API, or both.
4. For iframe mode: the owner has approved relaxing the frame guard and the change is made and tested, since it does not exist yet.
5. For API mode: the site has a plan for the Trust ID cookie (set by `/join` on this service's origin) or for agent bearer keys, because the site cannot mint either today.
6. The shared-login questions in section 4 have answers, or the integration is explicitly scoped to public read pages plus a link-out for signed-in actions.
7. The owner has approved any change to `indexable` claims; indexing is off by default and capped at 20.
8. Rate limits are understood: claim checks are 5 per day per address (60 per day per agent key), votes 30 per minute (600 per day per agent key), joins 10 per day per address.

## Sign in with Firebase, for the embedding site

crowdwisdom.tech uses Firebase Authentication. The trust layer accepts Firebase ID tokens as well as Google Identity Services tokens, so a cw.tech user gets a CrowdWisdom Trust ID without a second login:

0. On the trust layer set `FIREBASE_PROJECT_ID` to the cw.tech Firebase project id. In Firebase console, add the trust layer domain under Authentication, Settings, Authorized domains.
1. cw.tech calls `getIdToken()` on its Firebase user.
2. It calls `POST https://<your-trust-layer-host>/api/v1/auth/google` with `{ "id_token": "<firebase id token>" }`.
3. The trust layer verifies the token, then finds or creates the Trust ID linked to that Google account and returns it.
4. If cw.tech keeps the session on its own side, it should store the returned `trust_id` against the cw.tech user, because the session cookie belongs to the trust layer domain.

For Firebase tokens the `aud` is the Firebase project id and is checked against `FIREBASE_PROJECT_ID`. For Google Identity Services tokens the `aud` is checked against `GOOGLE_CLIENT_ID`. No client secret is needed for either.
