// Prints the devnet SOL balance of each anchor keypair in .keys/ (public address only).
import { readFileSync } from "node:fs";
import { getBase58Codec } from "@solana/kit";
for (const p of [".keys/anchor-devnet.json", ".keys/anchor-devnet-2.json"]) {
  const bytes = new Uint8Array(JSON.parse(readFileSync(p, "utf8")) as number[]);
  const address = getBase58Codec().decode(bytes.subarray(32));
  const res = await fetch("https://api.devnet.solana.com", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "getBalance", params: [address] }) });
  const j = (await res.json()) as { result?: { value: number } };
  console.log(p, address, (j.result?.value ?? -1) / 1e9, "SOL");
}
