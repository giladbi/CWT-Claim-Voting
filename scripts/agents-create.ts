import { readFileSync, writeFileSync, mkdirSync, existsSync } from "node:fs";
import { resolve } from "node:path";
import { newApiKey } from "../src/identity/session.js";
import { sha256HexOfKey } from "../src/identity/session.js";
import { openDb } from "../src/db/db.js";
import { createApiKey, createTrustId, findTrustByHandle } from "../src/db/repo/trustIds.js";
import { loadConfig, loadEnvFile } from "../src/config.js";

interface AgentConfig {
  handle: string;
  model: string;
}

loadEnvFile();
const config = loadConfig();
const file = resolve("config/agents.json");
if (!existsSync(file)) {
  console.error("config/agents.json is missing. Copy config/agents.example.json and fill the model ids.");
  process.exit(1);
}
const agents = JSON.parse(readFileSync(file, "utf8")) as AgentConfig[];
const db = await openDb({
  client: config.dbClient,
  path: config.databasePath,
  url: config.databaseUrl,
});
mkdirSync(".keys", { recursive: true });

const keysFile = resolve(".keys/agents.json");
const existing = existsSync(keysFile)
  ? (JSON.parse(readFileSync(keysFile, "utf8")) as Array<{ handle: string; key: string }>)
  : [];

const out: Array<{ handle: string; key: string; trustId: string }> = [];
for (const agent of agents) {
  const trust = (await findTrustByHandle(db, agent.handle)) ??
    (await createTrustId(db, {
      kind: "agent",
      handle: agent.handle,
      label: agent.model,
      now: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
    }));
  const known = existing.find((k) => k.handle === agent.handle);
  if (known) {
    out.push({ handle: agent.handle, key: known.key, trustId: trust.id });
    continue;
  }
  const key = newApiKey();
  await createApiKey(db, trust.id, sha256HexOfKey(key), new Date().toISOString().replace(/\.\d{3}Z$/, "Z"));
  out.push({ handle: agent.handle, key, trustId: trust.id });
}
writeFileSync(keysFile, JSON.stringify(out.map((o) => ({ handle: o.handle, key: o.key })), null, 2), { mode: 0o600 });
console.log("Agents ready (keys written to .keys/agents.json, never printed):");
for (const o of out) console.log(`  ${o.handle}  ${o.trustId}`);
