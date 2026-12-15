import { loadConfig, loadEnvFile } from "../src/config.js";
import { openDb, nowIso } from "../src/db/db.js";
import { createSolanaMemoAnchor } from "../src/anchor/solanaMemo.js";
import { anchorTrustReceipt } from "../src/receipts/trustReceipt.js";

loadEnvFile();
const config = loadConfig();
const trustId = (process.argv[2] ?? "").trim();
if (!trustId) {
  console.error("Usage: tsx scripts/anchor-trust.ts <trust_id>");
  process.exit(1);
}
const db = await openDb({
  client: config.dbClient,
  path: config.databasePath,
  url: config.databaseUrl,
});
const anchor = createSolanaMemoAnchor({
  rpcUrl: config.solanaRpcUrl,
  cluster: config.solanaCluster,
  keypairPath: config.solanaKeypairPath,
});
try {
  const receipt = await anchorTrustReceipt(db, anchor, trustId, nowIso());
  console.log(JSON.stringify(receipt, null, 2));
} finally {
  await db.close();
}
