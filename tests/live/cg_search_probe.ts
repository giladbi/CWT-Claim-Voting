// Shows what CoinGecko search returns for a cashtag asset query versus the bare ticker.
import { loadEnvFile, loadConfig } from "../../src/config.js";
import { createCoinGeckoClient } from "../../src/coingecko/client.js";
loadEnvFile(".env");
const cfg = loadConfig({ SESSION_SECRET: "x", ADMIN_TOKEN: "x", ...process.env, DB_CLIENT: "sqlite" });
const cg = createCoinGeckoClient({ apiKey: cfg.coingeckoApiKey, keyType: cfg.coingeckoKeyType });
for (const q of ["$BTC", "BTC"]) {
  const r = await cg.search(q);
  console.log(q, r.length, JSON.stringify(r.slice(0, 4)));
}
