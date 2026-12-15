/** Sign in with a Solana wallet: GET /api/v1/auth/solana/nonce, POST /api/v1/auth/solana and the /join button. */

import { describe, expect, it } from "vitest";
import request from "supertest";
import { generateKeyPairSigner, getBase58Decoder, signBytes } from "@solana/kit";
import { makeHarness } from "../helpers/harness.js";
import { findTrustBySolanaAddress, listTrustIds } from "../../src/db/repo/trustIds.js";
import { verifyTrustCookie } from "../../src/identity/session.js";
import { applySchema } from "../../src/db/db.js";

function trustCookieFrom(res: request.Response, secret: string): string | null {
  const raw = res.headers["set-cookie"] as unknown as string[] | undefined;
  const cookie = (raw ?? []).find((c) => c.startsWith("cwt_tid="));
  if (!cookie) return null;
  return verifyTrustCookie(decodeURIComponent(cookie.split(";")[0]!.slice("cwt_tid=".length)), secret);
}

async function signedBody(
  h: Awaited<ReturnType<typeof makeHarness>>,
  signer: Awaited<ReturnType<typeof generateKeyPairSigner>>,
  edit: (message: string) => string = (m) => m,
  encoding: "base58" | "base64" = "base64",
) {
  const nonceRes = await request(h.app).get("/api/v1/auth/solana/nonce");
  expect(nonceRes.status).toBe(200);
  const message = edit(nonceRes.body.message as string);
  const sig = await signBytes(signer.keyPair.privateKey, new TextEncoder().encode(message));
  const signature = encoding === "base64" ? Buffer.from(sig).toString("base64") : getBase58Decoder().decode(sig);
  return { address: signer.address, message, signature };
}

describe("Solana wallet sign in", () => {
  it("nonce message names the domain and a nonce", async () => {
    const h = await makeHarness();
    const res = await request(h.app).get("/api/v1/auth/solana/nonce");
    expect(res.status).toBe(200);
    expect(res.body.message).toContain("Sign in to CrowdWisdom Trust Layer\nDomain: localhost:3000\nNonce: ");
  });

  it("valid signature creates a Trust ID and sets the cookie; same address signs in to the same Trust ID", async () => {
    const h = await makeHarness();
    const signer = await generateKeyPairSigner();
    const first = await request(h.app).post("/api/v1/auth/solana").send(await signedBody(h, signer));
    expect(first.status).toBe(200);
    expect(first.body.created).toBe(true);
    expect(first.body.trust.solana_address).toBe(signer.address);
    expect(trustCookieFrom(first, h.config.sessionSecret)).toBe(first.body.trust.id);
    expect((await findTrustBySolanaAddress(h.db, signer.address))?.id).toBe(first.body.trust.id);

    const second = await request(h.app).post("/api/v1/auth/solana").send(await signedBody(h, signer, undefined, "base58"));
    expect(second.status).toBe(200);
    expect(second.body.created).toBe(false);
    expect(second.body.trust.id).toBe(first.body.trust.id);
    const persons = (await listTrustIds(h.db, "person")).filter((t) => t.id === first.body.trust.id);
    expect(persons).toHaveLength(1);
  });

  it("wrong signature is 401", async () => {
    const h = await makeHarness();
    const signer = await generateKeyPairSigner();
    const other = await generateKeyPairSigner();
    const body = await signedBody(h, other);
    const res = await request(h.app).post("/api/v1/auth/solana").send({ ...body, address: signer.address });
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("bad_signature");
    expect(trustCookieFrom(res, h.config.sessionSecret)).toBeNull();
  });

  it("reused nonce is 401", async () => {
    const h = await makeHarness();
    const signer = await generateKeyPairSigner();
    const body = await signedBody(h, signer);
    expect((await request(h.app).post("/api/v1/auth/solana").send(body)).status).toBe(200);
    const again = await request(h.app).post("/api/v1/auth/solana").send(body);
    expect(again.status).toBe(401);
    expect(again.body.error.code).toBe("nonce_used");
  });

  it("parallel posts of the same signed message: exactly one 200", async () => {
    const h = await makeHarness();
    const signer = await generateKeyPairSigner();
    const body = await signedBody(h, signer);
    const results = await Promise.all(
      Array.from({ length: 5 }, () => request(h.app).post("/api/v1/auth/solana").send(body)),
    );
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(results.filter((r) => r.status === 401)).toHaveLength(4);
  });

  it("a bad signature does not burn the nonce for the real signer", async () => {
    const h = await makeHarness();
    const signer = await generateKeyPairSigner();
    const body = await signedBody(h, signer);
    const forged = Buffer.alloc(64, 1).toString("base64");
    expect((await request(h.app).post("/api/v1/auth/solana").send({ ...body, signature: forged })).status).toBe(401);
    expect((await request(h.app).post("/api/v1/auth/solana").send(body)).status).toBe(200);
  });

  it("expired nonce is 401", async () => {
    const h = await makeHarness();
    const signer = await generateKeyPairSigner();
    const body = await signedBody(h, signer);
    h.clock.advanceMs(5 * 60 * 1000 + 1000);
    const res = await request(h.app).post("/api/v1/auth/solana").send(body);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("nonce_expired");
  });

  it("wrong domain is 401", async () => {
    const h = await makeHarness();
    const signer = await generateKeyPairSigner();
    const body = await signedBody(h, signer, (m) => m.replace("Domain: localhost:3000", "Domain: evil.example"));
    const res = await request(h.app).post("/api/v1/auth/solana").send(body);
    expect(res.status).toBe(401);
    expect(res.body.error.code).toBe("bad_domain");
  });

  it("/join shows the wallet button", async () => {
    const h = await makeHarness();
    const res = await request(h.app).get("/join");
    expect(res.status).toBe(200);
    expect(res.text).toContain("Sign in with Solana wallet");
    expect(res.text).toContain("No Solana wallet found in this browser");
  });

  it("applySchema is idempotent with the solana_address migration", async () => {
    const h = await makeHarness();
    await applySchema(h.db);
    await applySchema(h.db);
    expect(await findTrustBySolanaAddress(h.db, "none")).toBeNull();
  });
});

describe("solana_address migration on an older Postgres table (pg-mem)", () => {
  it("adds the column and the unique index once, then is a no op", async () => {
    const { newDb } = await import("pg-mem");
    const { Pool } = newDb().adapters.createPg();
    const pool = new Pool();
    await pool.query(
      "CREATE TABLE trust_ids (id TEXT PRIMARY KEY, kind TEXT NOT NULL, handle TEXT NOT NULL UNIQUE, label TEXT, google_sub TEXT, claimed INTEGER NOT NULL DEFAULT 1, created_at TEXT NOT NULL)",
    );
    await expect(pool.query("SELECT solana_address FROM trust_ids LIMIT 1")).rejects.toThrow();
    await pool.query("ALTER TABLE trust_ids ADD COLUMN solana_address TEXT");
    const index =
      "CREATE UNIQUE INDEX IF NOT EXISTS trust_ids_solana_address ON trust_ids (solana_address) WHERE solana_address IS NOT NULL";
    await pool.query(index);
    await pool.query(index);
    await pool.query("SELECT solana_address FROM trust_ids LIMIT 1");
    await pool.query("INSERT INTO trust_ids (id, kind, handle, solana_address, created_at) VALUES ('a', 'person', 'a1', 'X', 'now')");
    await expect(
      pool.query("INSERT INTO trust_ids (id, kind, handle, solana_address, created_at) VALUES ('b', 'person', 'b1', 'X', 'now')"),
    ).rejects.toThrow();
    await pool.end();
  });
});
