import { Router, type Request, type Response } from "express";
import type { AppDeps } from "../api/routes.js";
import { findClaim, hideClaim, listClaims, setClaimIndexable, countIndexable } from "../db/repo/claims.js";
import { countReceipts, findReceipt, listReceiptsToAnchor, markReceiptRetry } from "../db/repo/receipts.js";
import { runSettlement } from "../settle/job.js";
import { runAnchorJob } from "../anchor/job.js";
import { iso, utcDay } from "../core/clock.js";
import { layout, errorPage } from "../web/views/layout.js";
import { escapeHtml } from "../core/text.js";

const ADMIN_COOKIE = "cwt_admin";

function isAdmin(req: Request, adminToken: string): boolean {
  const cookie = req.headers.cookie ?? "";
  return cookie.split(";").some((part) => {
    const [k, v] = part.trim().split("=");
    return k === ADMIN_COOKIE && decodeURIComponent(v ?? "") === adminToken;
  });
}

function loginPage(error?: string): string {
  return `<h1>Admin</h1>${error ? `<p class="bad">${escapeHtml(error)}</p>` : ""}
<form method="post" action="/admin/login">
<div class="field"><label class="small" for="token">Admin token</label><input id="token" name="token" type="password"></div>
<button class="btn primary" type="submit">Sign in</button></form>`;
}

export function adminRouter(deps: AppDeps): Router {
  const router = Router();
  const { db, config, clock } = deps;

  router.get("/login", (req, res) => {
    res.send(layout({ title: "Admin", trust: req.trust, mock: deps.mock, body: loginPage() }));
  });

  router.post("/login", (req, res) => {
    const body = req.body as { token?: string };
    if (body.token !== config.adminToken) {
      res.status(401).send(layout({ title: "Admin", trust: req.trust, mock: deps.mock, body: loginPage("Wrong token.") }));
      return;
    }
    res.append("Set-Cookie", `${ADMIN_COOKIE}=${encodeURIComponent(config.adminToken)}; Path=/admin; HttpOnly; SameSite=Lax`);
    res.redirect("/admin");
  });

  router.use((req, res, next) => {
    if (!isAdmin(req, config.adminToken)) {
      res.status(401).send(errorPage(401, "Admin token needed.", req.trust));
      return;
    }
    next();
  });

  router.get("/", async (req, res, next) => {
    try {
      const claims = await listClaims(db, { status: ["open", "settled", "void", "hidden"], limit: 100 });
      const callsToday =
        (await db.get<{ calls: number }>("SELECT calls FROM cg_calls WHERE day = ?", utcDay(clock.now())))?.calls ?? 0;
      const receipts = await listReceiptsToAnchor(db, 8, 20);
      const rows = claims
        .map(
          (c) => `<tr><td><a href="/c/${escapeHtml(c.id)}">${escapeHtml(c.id)}</a></td><td>${escapeHtml(c.status)}</td><td class="small">${escapeHtml(c.statement.slice(0, 70))}</td>
<td>
<form method="post" action="/admin/claims/${escapeHtml(c.id)}/hide" style="display:inline"><button class="btn" type="submit">Hide</button></form>
<form method="post" action="/admin/claims/${escapeHtml(c.id)}/indexable" style="display:inline"><button class="btn" type="submit">${c.indexable ? "Unindex" : "Index"}</button></form>
</td></tr>`,
        )
        .join("");
      res.send(
        layout({
          title: "Admin",
          trust: req.trust,
          mock: deps.mock,
          body: `<h1>Admin</h1>
<p class="small">CoinGecko calls today: ${callsToday} · indexable claims: ${await countIndexable(db)} of 20 · receipts anchored: ${await countReceipts(db, "anchored")}, pending or failed: ${(await countReceipts(db, "pending")) + (await countReceipts(db, "failed"))}</p>
<form method="post" action="/admin/jobs/settle" style="display:inline"><button class="btn" type="submit">Run settle job</button></form>
<form method="post" action="/admin/jobs/anchor" style="display:inline"><button class="btn" type="submit">Run anchor job</button></form>
<h2>Claims</h2>
<table><tr><th>Id</th><th>Status</th><th>Statement</th><th>Actions</th></tr>${rows}</table>
<h2>Receipts waiting</h2>
${
  receipts.length === 0
    ? '<p class="small">None.</p>'
    : `<table><tr><th>Id</th><th>Status</th><th>Attempts</th><th>Last error</th><th></th></tr>${receipts
        .map(
          (r) =>
            `<tr><td>${escapeHtml(r.id)}</td><td>${escapeHtml(r.anchorStatus)}</td><td>${r.attempts}</td><td class="small">${escapeHtml(r.lastError ?? "")}</td><td><form method="post" action="/admin/receipts/${escapeHtml(r.id)}/retry"><button class="btn" type="submit">Retry</button></form></td></tr>`,
        )
        .join("")}</table>`
}
`,
        }),
      );
    } catch (error) {
      next(error);
    }
  });

  router.post("/jobs/settle", async (req, res, next) => {
    try {
      const summary = await runSettlement({ db, clock, scoreProvider: deps.scoreProvider, cluster: config.solanaCluster });
      res.json(summary);
    } catch (error) {
      next(error);
    }
  });

  router.post("/jobs/anchor", async (req, res, next) => {
    try {
      const summary = await runAnchorJob({ db, clock, anchor: deps.anchor });
      res.json(summary);
    } catch (error) {
      next(error);
    }
  });

  router.post("/claims/:id/hide", async (req, res, next) => {
    try {
      const claim = await findClaim(db, String(req.params.id));
      if (!claim) {
        res.status(404).send(errorPage(404, "No such claim.", req.trust));
        return;
      }
      await hideClaim(db, claim.id);
      res.redirect("/admin");
    } catch (error) {
      next(error);
    }
  });

  router.post("/claims/:id/indexable", async (req, res, next) => {
    try {
      const claim = await findClaim(db, String(req.params.id));
      if (!claim) {
        res.status(404).send(errorPage(404, "No such claim.", req.trust));
        return;
      }
      if (claim.indexable === 0 && (await countIndexable(db)) >= 20) {
        res.status(409).send(errorPage(409, "The cap of 20 indexable claims is reached.", req.trust));
        return;
      }
      await setClaimIndexable(db, claim.id, claim.indexable === 0);
      res.redirect("/admin");
    } catch (error) {
      next(error);
    }
  });

  router.post("/receipts/:id/retry", async (req, res, next) => {
    try {
      const receipt = await findReceipt(db, String(req.params.id));
      if (!receipt) {
        res.status(404).send(errorPage(404, "No such receipt.", req.trust));
        return;
      }
      await markReceiptRetry(db, receipt.id);
      res.redirect("/admin");
    } catch (error) {
      next(error);
    }
  });

  return router;
}

void iso;
