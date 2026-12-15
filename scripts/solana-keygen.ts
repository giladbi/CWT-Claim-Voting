/**
 * Creates the Solana keypair used only to pay for Memo transactions.
 * Prints the public address; never prints or logs the secret bytes.
 */
import { generateKeyPairSync } from "node:crypto";
import { writeFileSync, mkdirSync, existsSync } from "node:fs";
import { dirname } from "node:path";
import { loadEnvFile } from "../src/config.js";

loadEnvFile();
const path = process.env.SOLANA_KEYPAIR_PATH ?? "./.keys/anchor-devnet.json";
if (existsSync(path)) {
  console.log(`Keypair already exists at ${path}. Nothing written.`);
  process.exit(0);
}
const { publicKey, privateKey } = generateKeyPairSync("ed25519");
const seed = privateKey.export({ type: "pkcs8", format: "der" }).subarray(-32);
const pub = publicKey.export({ type: "spki", format: "der" }).subarray(-32);
const bytes = Buffer.concat([seed, pub]);
mkdirSync(dirname(path), { recursive: true });
writeFileSync(path, JSON.stringify(Array.from(bytes)), { mode: 0o600 });
console.log(`Keypair written to ${path} (git-ignored).`);
const { getBase58Codec } = await import("@solana/kit");
console.log(`Public address (base58): ${getBase58Codec().decode(new Uint8Array(pub))}`);
console.log("Run: npm run solana:airdrop to ask the devnet faucet for test SOL.");
