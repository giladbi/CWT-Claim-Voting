import express, { type Express, type NextFunction, type Request, type Response } from "express";
import helmet from "helmet";
import { apiRouter, type AppDeps } from "./api/routes.js";
import { webRouter } from "./web/routes.js";
import { adminRouter } from "./admin/routes.js";
import { identityMiddleware } from "./identity/session.js";
import { rateLimiters, trapFieldGuard } from "./guard/rateLimit.js";
import { noindexMiddleware, robotsTxt } from "./guard/robots.js";
import { siteCapPeek, withSiteDailyCap } from "./guard/siteCap.js";

export function createApp(baseDeps: AppDeps): Express {
  // The site-wide daily cap on AI checks (CHECKS_PER_DAY_TOTAL) wraps the
  // checker, so the API and the web form share one counter in the database.
  const checksPerDayTotal = baseDeps.config.limits.checksPerDayTotal;
  const deps: AppDeps = {
    ...baseDeps,
    checker: withSiteDailyCap(baseDeps.checker, baseDeps.db, baseDeps.clock, checksPerDayTotal),
  };
  const app = express();
  app.set("trust proxy", 1);
  app.set("x-powered-by", false);
  // Framing is refused by default. Set FRAME_ANCESTORS to a comma separated list
  // of hosts to allow an embedding site, such as https://crowdwisdom.tech, to put
  // these pages in an iframe. Everything else stays SAMEORIGIN.
  const ancestors = (process.env.FRAME_ANCESTORS ?? "")
    .split(",")
    .map((host) => host.trim())
    .filter((host) => host.length > 0);
  app.use(
    helmet({
      contentSecurityPolicy: false,
      ...(ancestors.length > 0 ? { frameguard: false } : {}),
    }),
  );
  if (ancestors.length > 0) {
    app.use((_req, res, next) => {
      res.setHeader("Content-Security-Policy", `frame-ancestors 'self' ${ancestors.join(" ")}`);
      next();
    });
  }
  app.use(express.json({ limit: "32kb" }));
  app.use(express.urlencoded({ extended: false, limit: "32kb" }));
  app.use(identityMiddleware(deps.db, deps.config.sessionSecret));
  app.use(noindexMiddleware());

  const limits = rateLimiters(deps.config.limits);

  app.get("/robots.txt", robotsTxt);

  app.get("/healthz", (_req, res) => {
    res.json({
      ok: true,
      version: process.env.npm_package_version ?? "0.1.0",
      mock: deps.mock,
      cluster: deps.config.solanaCluster,
    });
  });

  app.post(
    "/api/v1/claims/check",
    trapFieldGuard(),
    siteCapPeek(deps.db, deps.clock, checksPerDayTotal),
    limits.claimChecks,
    limits.claimChecksAgent,
    (req, res, next) => {
      next();
    },
  );
  app.post("/api/v1/claims/:id/votes", limits.votes, limits.votesAgent, (_req, _res, next) => next());
  app.post("/join", limits.joins, (_req, _res, next) => next());
  app.post("/api/v1/auth/google", limits.googleAuth, (_req, _res, next) => next());
  app.post("/auth/google-web", limits.googleAuth, (_req, _res, next) => next());
  app.post("/api/v1/auth/solana", limits.googleAuth, (_req, _res, next) => next());
  app.post("/admin/login", limits.adminLogin, (_req, _res, next) => next());

  app.use("/api/v1", apiRouter(deps));
  app.use("/admin", adminRouter(deps));
  app.use("/", webRouter(deps));

  app.use((req: Request, res: Response) => {
    if (req.path.startsWith("/api/")) {
      res.status(404).json({ error: { code: "not_found", message: "No such route." } });
      return;
    }
    res.status(404).send("Not found");
  });

  app.use((error: Error, req: Request, res: Response, next: NextFunction) => {
    void next;
    const message = error instanceof Error ? error.message : "Something went wrong.";
    if (req.path.startsWith("/api/")) {
      res.status(500).json({ error: { code: "server_error", message } });
      return;
    }
    res.status(500).send(`<h1>Something went wrong</h1><p>${message.replace(/</g, "&lt;")}</p>`);
  });

  return app;
}
