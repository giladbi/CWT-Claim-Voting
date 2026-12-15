#!/usr/bin/env node
// Smoke test for a deployed instance. No dependencies, plain node ESM.
// Usage: node scripts/smoke-deploy.mjs [base-url]
// Default base URL: http://localhost:3000
// Prints one line per check and exits 1 on the first failure.

const base = (process.argv[2] ?? "http://localhost:3000").replace(/\/+$/, "");

// The stats endpoint must return exactly these top level keys.
const STATS_KEYS = [
  "claims",
  "openClaims",
  "positions",
  "settled",
  "anchored",
  "pending",
  "trustIds",
  "people",
  "agents",
  "sources",
];

// The home page title tag ends with this text.
const SITE_TITLE = "Community Claim Voting";

function excerpt(text, max = 160) {
  const flat = String(text).replace(/\s+/g, " ").trim();
  return flat.length > max ? flat.slice(0, max) + "..." : flat;
}

function fail(name, detail) {
  console.log(`FAIL ${name}: ${detail}`);
  process.exit(1);
}

async function get(path) {
  const url = base + path;
  let res;
  try {
    res = await fetch(url);
  } catch (error) {
    fail(path, `request failed: ${error instanceof Error ? error.message : String(error)}`);
  }
  const body = await res.text();
  return { status: res.status, body };
}

async function main() {
  console.log(`Smoke test against ${base}`);

  // 1. Health check.
  {
    const { status, body } = await get("/healthz");
    if (status !== 200) fail("GET /healthz", `status ${status}, body: ${excerpt(body)}`);
    console.log(`OK   GET /healthz: status ${status}, body: ${excerpt(body)}`);
  }

  // 2. Home page returns 200 and carries the site title.
  {
    const { status, body } = await get("/");
    if (status !== 200) fail("GET /", `status ${status}, body: ${excerpt(body)}`);
    if (!body.includes(SITE_TITLE)) {
      fail("GET /", `status ${status}, title text "${SITE_TITLE}" not found, body: ${excerpt(body)}`);
    }
    console.log(`OK   GET /: status ${status}, contains "${SITE_TITLE}"`);
  }

  // 3. Stats returns JSON with the expected top level keys.
  {
    const { status, body } = await get("/api/v1/stats");
    if (status !== 200) fail("GET /api/v1/stats", `status ${status}, body: ${excerpt(body)}`);
    let data;
    try {
      data = JSON.parse(body);
    } catch {
      fail("GET /api/v1/stats", `status ${status}, body is not JSON: ${excerpt(body)}`);
    }
    const missing = STATS_KEYS.filter((key) => !(key in data));
    if (missing.length > 0) {
      fail("GET /api/v1/stats", `status ${status}, missing keys: ${missing.join(", ")}, body: ${excerpt(body)}`);
    }
    console.log(`OK   GET /api/v1/stats: status ${status}, keys present, body: ${excerpt(body)}`);
  }

  // 4. Claims list returns JSON.
  {
    const { status, body } = await get("/api/v1/claims?limit=5");
    if (status !== 200) fail("GET /api/v1/claims?limit=5", `status ${status}, body: ${excerpt(body)}`);
    let data;
    try {
      data = JSON.parse(body);
    } catch {
      fail("GET /api/v1/claims?limit=5", `status ${status}, body is not JSON: ${excerpt(body)}`);
    }
    const count = Array.isArray(data.claims) ? data.claims.length : "no claims array";
    console.log(`OK   GET /api/v1/claims?limit=5: status ${status}, claims: ${count}`);
  }

  console.log("All checks passed.");
}

main().catch((error) => {
  console.log(`FAIL unexpected: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
