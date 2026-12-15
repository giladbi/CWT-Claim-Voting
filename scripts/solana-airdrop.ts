/**
 * Asks the Solana devnet faucet for test SOL for the anchor wallet.
 * Devnet only: it refuses to run against mainnet.
 */
import { readFileSync } from "node:fs";
import { loadEnvFile } from "../src/config.js";

loadEnvFile();
const cluster = process.env.SOLANA_CLUSTER ?? "devnet";
const rpcUrl = process.env.SOLANA_RPC_URL ?? "https://api.devnet.solana.com";
const path = process.env.SOLANA_KEYPAIR_PATH ?? "./.keys/anchor-devnet.json";
if (cluster !== "devnet") {
  console.error("This script only runs on devnet.");
  process.exit(1);
}
const bytes = new Uint8Array(JSON.parse(readFileSync(path, "utf8")) as number[]);
const publicKey = Buffer.from(bytes.subarray(32)).toString("base64url");
void publicKey;
const { getBase58Codec } = await import("@solana/kit");
const address = getBase58Codec().decode(new Uint8Array(bytes.subarray(32)));
console.log(`Asking the devnet faucet for 1 SOL to ${address}`);
const res = await fetch(rpcUrl, {
  method: "POST",
  headers: { "content-type": "application/json" },
  body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "requestAirdrop", params: [address, 1_000_000_000] }),
});
const json = (await res.json()) as { result?: string; error?: { message?: string } };
if (json.error) {
  console.error(`The faucet refused: ${json.error.message ?? "unknown"}. Use https://faucet.solana.com with the address above.`);
  process.exit(1);
}
console.log(`Airdrop requested: ${json.result}`);
