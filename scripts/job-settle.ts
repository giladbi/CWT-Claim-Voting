import { loadConfig, loadEnvFile } from "../src/config.js";
import { openDb } from "../src/db/db.js";
import { realClock } from "../src/core/clock.js";
import { createBasicScoreProvider } from "../src/scoring/provider.js";
import { listScoreEvents } from "../src/db/repo/voting.js";
import { runSettlement } from "../src/settle/job.js";

loadEnvFile();
const config = loadConfig();
const db = await openDb({
  client: config.dbClient,
  path: config.databasePath,
  url: config.databaseUrl,
});
const summary = await runSettlement({
  db,
  clock: realClock,
  scoreProvider: createBasicScoreProvider((id) => listScoreEvents(db, id)),
  cluster: config.solanaCluster,
});
console.log(JSON.stringify(summary, null, 2));
