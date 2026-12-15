#!/usr/bin/env node
/**
 * Checks one record with no app code: downloads it, recomputes the SHA-256 of
 * its canonical JSON (RFC 8785), reads the Memo transaction back from Solana
 * and compares the two hashes.
 *
 * Usage:
 *   node scripts/verify-receipt.mjs <receipt id or URL> [--base http://localhost:3000]
 * Environment: SOLANA_RPC_URL (default https://api.devnet.solana.com)
 */
import { createHash } from "node:crypto";
import canonicalize from "canonicalize";

const args = process.argv.slice(2);
const target = args.find((a) => !a.startsWith("--"));
const baseFlag = args.indexOf("--base");
const base = baseFlag >= 0 && args[baseFlag + 1] ? args[baseFlag + 1] : process.env.BASE_URL ?? "http://localhost:3000";
const rpcUrl = process.env.SOLANA_RPC_URL ?? "https://api.devnet.solana.com";

if (!target) {
  console.error("Usage: node scripts/verify-receipt.mjs <receipt id or URL> [--base http://localhost:3000]");
  process.exit(2);
}

const id = target.includes("/api/v1/receipts/")
  ? target.split("/api/v1/receipts/")[1].split(/[?#]/)[0]
  : target.includes("/verify/")
    ? target.split("/verify/")[1].split(/[?#]/)[0]
    : target;

const apiUrl = `${base.replace(/\/+$/, "")}/api/v1/receipts/${id}`;
const res = await fetch(apiUrl);
if (!res.ok) {
  console.error(`FAIL  cannot fetch the record: ${apiUrl} returned ${res.status}`);
  process.exit(1);
}
const body = await res.json();
const recomputed = createHash("sha256").update(canonicalize(body.record), "utf8").digest("hex");
const hashOk = recomputed === body.sha256;
console.log(`${hashOk ? "PASS" : "FAIL"}  record hash recomputed: ${recomputed}`);

let memo = null;
if (body.tx_signature) {
  const rpc = await fetch(rpcUrl, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      jsonrpc: "2.0",
      id: 1,
      method: "getTransaction",
      params: [body.tx_signature, { encoding: "jsonParsed", maxSupportedTransactionVersion: 0, commitment: "confirmed" }],
    }),
  });
  const json = await rpc.json();
  const tx = json.result;
  const instructions = tx?.transaction?.message?.instructions ?? [];
  for (const ix of instructions) {
    if (typeof ix.parsed === "string") memo = ix.parsed;
    else if (ix.parsed && typeof ix.parsed.info === "string") memo = ix.parsed.info;
  }
  const logs = tx?.meta?.logMessages ?? [];
  for (const line of logs) {
    const m = /^Program log: Memo(?: \(len \d+\))?: ?(.*)$/.exec(line);
    if (m) memo = m[1];
  }
  console.log(`${memo ? "PASS" : "FAIL"}  memo found on Solana: ${memo ?? "not found"}`);
} else {
  console.log("FAIL  no Solana transaction for this record yet");
}

const parsed = memo ? /^cwt-trust:v1:(r_[a-z0-9]+):([0-9a-f]{64})$/.exec(memo) : null;
const memoOk = Boolean(parsed && parsed[1] === id && parsed[2] === body.sha256);
console.log(`${memoOk ? "PASS" : "FAIL"}  hashes match`);
process.exit(hashOk && memoOk ? 0 : 1);
