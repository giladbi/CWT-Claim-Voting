import { loadConfig, loadEnvFile } from "./config.js";
import { openDb } from "./db/db.js";
import { realClock } from "./core/clock.js";
import { createApp } from "./app.js";
import type { AppDeps } from "./api/routes.js";
import { createFireworksChecker } from "./checker/fireworks.js";
import { createMockChecker } from "./checker/mock.js";
import { createCoinGeckoClient } from "./coingecko/client.js";
import { createFakeCoinGecko } from "./coingecko/fake.js";
import { FakeAnchor } from "./anchor/anchor.js";
import { createSolanaMemoAnchor } from "./anchor/solanaMemo.js";
import { createCoinGeckoPriceResolver } from "./resolvers/coingeckoPrice.js";
import { createEvidenceQuoteResolver } from "./resolvers/generalFact.js";
import { registerResolver } from "./resolvers/resolver.js";
import { registerSourceFetcher } from "./sources/registry.js";
import { createXFetcher } from "./sources/x.js";
import { createYouTubeFetcher } from "./sources/youtube.js";
import { createTelegramFetcher } from "./sources/telegram.js";
import { createBasicScoreProvider } from "./scoring/provider.js";
import { listScoreEvents } from "./db/repo/voting.js";
import { runSettlement } from "./settle/job.js";
import { runAnchorJob } from "./anchor/job.js";
import { takeDailyUnit } from "./guard/dailyCounter.js";

loadEnvFile();
const config = loadConfig();
const db = await openDb({
  client: config.dbClient,
  path: config.databasePath,
  url: config.databaseUrl,
});
const mock = config.mockExternal;

const coingecko = mock
  ? createFakeCoinGecko(new Map(), { search: [{ id: "bitcoin", symbol: "btc", name: "Bitcoin", market_cap_rank: 1 }] })
  : createCoinGeckoClient({
      apiKey: config.coingeckoApiKey,
      keyType: config.coingeckoKeyType,
      onCall: () => {
        const day = new Date().toISOString().slice(0, 10);
        void db
          .run("INSERT INTO cg_calls (day, calls) VALUES (?, 1) ON CONFLICT(day) DO UPDATE SET calls = cg_calls.calls + 1", day)
          .catch((e: unknown) => console.error("cg_calls update failed", e));
      },
    });

registerResolver(createCoinGeckoPriceResolver(coingecko));
registerResolver(createEvidenceQuoteResolver());

// Source intake reads outside pages, so it is off in mock mode.
if (!mock) {
  registerSourceFetcher(createXFetcher({ bearerToken: config.xBearerToken }));
  // Paid YouTube transcripts through Apify: on only with a token and a daily
  // limit above 0. The limit is one counter for the whole site, in the database.
  const apifyOn = config.apifyToken.length > 0 && config.apifyYtDailyLimit > 0;
  registerSourceFetcher(
    createYouTubeFetcher({
      apiKey: config.youtubeApiKey,
      ...(apifyOn
        ? {
            apify: {
              token: config.apifyToken,
              actorId: config.apifyYtActor,
              timeoutMs: config.apifyYtTimeoutSeconds * 1000,
              takeBudget: () => takeDailyUnit(db, "apify_yt", config.apifyYtDailyLimit, realClock.now()),
            },
          }
        : {}),
    }),
  );
  registerSourceFetcher(createTelegramFetcher());
}

const deps: AppDeps = {
  config,
  db,
  clock: realClock,
  checker: mock
    ? createMockChecker()
    : createFireworksChecker({
        apiKey: config.fireworksApiKey,
        baseUrl: config.fireworksBaseUrl,
        model: config.fireworksModelCheck,
      }),
  coingecko,
  anchor: mock
    ? new FakeAnchor()
    : createSolanaMemoAnchor({
        rpcUrl: config.solanaRpcUrl,
        cluster: config.solanaCluster,
        keypairPath: config.solanaKeypairPath,
        ...(config.solanaKeypairJson.trim().length > 0
          ? { keypairJson: config.solanaKeypairJson }
          : {}),
      }),
  scoreProvider: createBasicScoreProvider((trustId) => listScoreEvents(db, trustId)),
  mock,
};

const app = createApp(deps);

app.listen(config.port, () => {
  console.log(`Listening on ${config.baseUrl} (mock: ${mock ? "on" : "off"}, cluster: ${config.solanaCluster})`);
});

if (config.jobsEnabled) {
  // A run is skipped while the last one is still active (bug N2).
  let settling = false;
  setInterval(() => {
    if (settling) return;
    settling = true;
    runSettlement({ db, clock: realClock, scoreProvider: deps.scoreProvider, cluster: config.solanaCluster })
      .then((s) => {
        if (s.settled > 0 || s.errors.length > 0) console.log("settle", s);
      })
      .catch((e: unknown) => console.error("settle job failed", e))
      .finally(() => {
        settling = false;
      });
  }, 120_000);
  let anchoring = false;
  setInterval(() => {
    if (anchoring) return;
    anchoring = true;
    runAnchorJob({ db, clock: realClock, anchor: deps.anchor })
      .then((s) => {
        if (s.anchored > 0 || s.failed > 0) console.log("anchor", s);
      })
      .catch((e: unknown) => console.error("anchor job failed", e))
      .finally(() => {
        anchoring = false;
      });
  }, 60_000);
}
