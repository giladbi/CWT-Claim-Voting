/**
 * Sign in with a Solana wallet: the wallet signs a plain text message (no
 * transaction). The nonce is HMAC-signed with the session secret, expires after
 * 5 minutes and is accepted once per process.
 */

import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { getBase58Encoder, getPublicKeyFromAddress, isAddress, signatureBytes, verifySignature } from "@solana/kit";
import type { Db } from "../db/db.js";
import type { TrustId } from "../core/types.js";
import { createTrustId, findTrustByHandle, findTrustBySolanaAddress } from "../db/repo/trustIds.js";

export const SOLANA_NONCE_TTL_MS = 5 * 60 * 1000;

export class SolanaAuthError extends Error {
  readonly status = 401;
  constructor(
    public readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "SolanaAuthError";
  }
}

export function signInMessage(domain: string, nonce: string, issued: string): string {
  return `Sign in to CrowdWisdom Trust Layer\nDomain: ${domain}\nNonce: ${nonce}\nIssued: ${issued}`;
}

function mac(secret: string, body: string): string {
  return createHmac("sha256", secret).update(`solana-nonce:${body}`).digest("base64url");
}

/** Returns a new nonce and the exact message the wallet must sign. */
export function newSolanaNonce(secret: string, domain: string, now: Date): { nonce: string; message: string; expires_at: string } {
  const exp = now.getTime() + SOLANA_NONCE_TTL_MS;
  const body = `${exp}.${randomBytes(12).toString("base64url")}`;
  const nonce = `${body}.${mac(secret, body)}`;
  return { nonce, message: signInMessage(domain, nonce, now.toISOString()), expires_at: new Date(exp).toISOString() };
}

const usedNonces = new Map<string, number>();

function decodeSignature(value: string): Uint8Array | null {
  try {
    const b58 = new Uint8Array(getBase58Encoder().encode(value));
    if (b58.length === 64) return b58;
  } catch {
    // not base58
  }
  const b64 = Buffer.from(value, "base64");
  return b64.length === 64 ? new Uint8Array(b64) : null;
}

/** Checks the message, nonce and signature. Returns the verified address. */
export async function verifySolanaSignIn(
  input: { address?: unknown; message?: unknown; signature?: unknown },
  opts: { secret: string; domain: string; now: Date },
): Promise<string> {
  const address = typeof input.address === "string" ? input.address.trim() : "";
  const message = typeof input.message === "string" ? input.message : "";
  const signature = typeof input.signature === "string" ? input.signature.trim() : "";
  if (!address || !message || !signature || !isAddress(address)) {
    throw new SolanaAuthError("bad_request", "Send address, message and signature.");
  }
  const match = /^Sign in to CrowdWisdom Trust Layer\nDomain: (.+)\nNonce: (\S+)\nIssued: (\S+)$/.exec(message);
  if (!match) throw new SolanaAuthError("bad_message", "The signed message is not a sign in message.");
  const [, domain, nonce] = match as unknown as [string, string, string];
  if (domain !== opts.domain) throw new SolanaAuthError("bad_domain", "The message names another domain.");
  const parts = nonce.split(".");
  if (parts.length !== 3) throw new SolanaAuthError("bad_nonce", "The nonce is not valid.");
  const body = `${parts[0]}.${parts[1]}`;
  const expected = Buffer.from(mac(opts.secret, body));
  const given = Buffer.from(parts[2]!);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    throw new SolanaAuthError("bad_nonce", "The nonce is not valid.");
  }
  const exp = Number(parts[0]);
  const nowMs = opts.now.getTime();
  if (!Number.isFinite(exp) || nowMs > exp) throw new SolanaAuthError("nonce_expired", "The nonce expired. Try again.");
  if (usedNonces.has(nonce)) throw new SolanaAuthError("nonce_used", "The nonce was already used. Try again.");
  for (const [n, e] of usedNonces) if (e < nowMs) usedNonces.delete(n);
  // Reserve the nonce before any await so parallel posts of the same message cannot both pass.
  usedNonces.set(nonce, exp);

  const sigBytes = decodeSignature(signature);
  if (!sigBytes) {
    usedNonces.delete(nonce);
    throw new SolanaAuthError("bad_signature", "The signature is not valid.");
  }
  let ok = false;
  try {
    const key = await getPublicKeyFromAddress(address as Parameters<typeof getPublicKeyFromAddress>[0]);
    ok = await verifySignature(key, signatureBytes(sigBytes), new TextEncoder().encode(message));
  } catch {
    ok = false;
  }
  if (!ok) {
    usedNonces.delete(nonce);
    throw new SolanaAuthError("bad_signature", "The signature is not valid.");
  }
  return address;
}

/** Returns the Trust ID linked to this Solana address, creating a person Trust ID when there is none. */
export async function signInWithSolana(db: Db, address: string, now: string): Promise<{ trust: TrustId; created: boolean }> {
  const existing = await findTrustBySolanaAddress(db, address);
  if (existing) return { trust: existing, created: false };
  const base = `sol_${address.slice(0, 6)}`;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    const handle = attempt === 0 ? base : `${base}_${1000 + Math.floor(Math.random() * 9000)}`;
    if (await findTrustByHandle(db, handle)) continue;
    try {
      const trust = await createTrustId(db, { kind: "person", handle, solanaAddress: address, now });
      return { trust, created: true };
    } catch (error) {
      if (!/unique|duplicate/i.test((error as Error).message ?? "")) throw error;
      const raced = await findTrustBySolanaAddress(db, address);
      if (raced) return { trust: raced, created: false };
    }
  }
  throw new Error("Could not create a Trust ID for that wallet.");
}
