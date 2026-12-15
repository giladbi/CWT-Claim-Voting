import { loadConfig, loadEnvFile } from "../src/config.js";
import { openDb } from "../src/db/db.js";
import { realClock } from "../src/core/clock.js";
import { createSolanaMemoAnchor } from "../src/anchor/solanaMemo.js";
import { runAnchorJob } from "../src/anchor/job.js";

loadEnvFile();
const config = loadConfig();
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
const summary = await runAnchorJob({ db, clock: realClock, anchor });
console.log(JSON.stringify(summary, null, 2));
