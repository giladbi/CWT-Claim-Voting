import { Router, type Request, type Response, type NextFunction } from "express";
import type { AppDeps } from "../api/routes.js";
import { explorerUrl, googleSignIn, isAuthError, resolveTrust } from "../api/routes.js";
import type { Claim } from "../core/types.js";
import { findClaim, findDraft, findSource, listClaims, listEvidence } from "../db/repo/claims.js";
import { createTrustId, findTrustByHandle, findTrustById, listTrustIds } from "../db/repo/trustIds.js";
import { findActiveSettlement, findVote, listScoreEvents, listVotes, tally } from "../db/repo/voting.js";
import { findReceipt, findReceiptByClaim } from "../db/repo/receipts.js";
import { runCheck, IntakeError } from "../claims/intake.js";
import { confirmDraft } from "../claims/confirm.js";
import { castVote, votePreview } from "../votes/votes.js";
import { scoreView } from "../scoring/basicScore.js";
import { verifyRecord } from "../receipts/verify.js";
import { getResolver } from "../resolvers/resolver.js";
import { iso } from "../core/clock.js";
import { isValidHandle, normalizeHandle } from "../core/ids.js";
import { clearTrustCookie, setTrustCookie } from "../identity/session.js";
import { layout, errorPage } from "./views/layout.js";
import {
  aboutPage,
  boardPage,
  claimPage,
  draftPage,
  homePage,
  joinPage,
  profilePage,
  submitPage,
  verifyPage,
  type ClaimCard,
  type DraftCandidateView,
  type EventRowView,
  type ScoreRowView,
} from "./views/pages.js";

async function countRow(db: AppDeps["db"], sql: string): Promise<number> {
  return (await db.get<{ n: number }>(sql))?.n ?? 0;
}

async function card(deps: AppDeps, claim: Claim): Promise<ClaimCard> {
  const t = await tally(deps.db, claim.id);
  const total = t.rightWeightBp + t.wrongWeightBp;
  return {
    claim,
    claimant: await findTrustById(deps.db, claim.claimantTrustId),
    tally: {
      rightVotes: t.rightVotes,
      wrongVotes: t.wrongVotes,
      shareRightBp: total === 0 ? null : Math.floor((t.rightWeightBp * 10000) / total),
    },
  };
}

async function allScoreRows(deps: AppDeps): Promise<ScoreRowView[]> {
  const trusts = await listTrustIds(deps.db);
  const rows: ScoreRowView[] = [];
  for (const trust of trusts) {
    rows.push({ trust, score: scoreView(trust.id, await listScoreEvents(deps.db, trust.id)) });
  }
  return rows.sort((a, b) => b.score.displayCp - a.score.displayCp);
}

function errorBody(message: string, backTo = "/submit", backLabel = "Try again"): string {
  return `<h1>That did not work</h1><p class="lead">${message}</p><p><a class="btn" href="${backTo}">${backLabel}</a></p>`;
}

export function webRouter(deps: AppDeps): Router {
  const router = Router();
  const { db, clock, config } = deps;
  const mock = deps.mock;

  router.get("/", async (req, res, next) => {
    try {
      const openClaims = await listClaims(db, { status: "open", limit: 200 });
      const open: ClaimCard[] = [];
      for (const c of openClaims.sort((a, b) => a.closesAt.localeCompare(b.closesAt)).slice(0, 8)) {
        open.push(await card(deps, c));
      }
      const settledClaims = await listClaims(db, { status: ["settled", "void"], limit: 8 });
      const settled: ClaimCard[] = [];
      for (const c of settledClaims) settled.push(await card(deps, c));
      const board = (await allScoreRows(deps)).filter((r) => r.score.ranked);
      res.send(
        layout({
          title: "Home",
          trust: req.trust,
          mock,
          body: homePage({
            open,
            settled,
            board,
            stats: {
              claims: await countRow(db, "SELECT COUNT(*) AS n FROM claims WHERE status != 'hidden'"),
              positions: await countRow(db, "SELECT COUNT(*) AS n FROM votes"),
              settled: await countRow(db, "SELECT COUNT(*) AS n FROM claims WHERE status IN ('settled','void')"),
              anchored: await countRow(db, "SELECT COUNT(*) AS n FROM receipts WHERE anchor_status = 'anchored'"),
              trustIds: await countRow(db, "SELECT COUNT(*) AS n FROM trust_ids"),
              agents: await countRow(db, "SELECT COUNT(*) AS n FROM trust_ids WHERE kind = 'agent'"),
            },
            now: clock.now(),
          }),
        }),
      );
    } catch (error) {
      next(error);
    }
  });

  router.get("/submit", (req, res) => {
    res.send(layout({ title: "Submit a claim", trust: req.trust, mock, body: submitPage() }));
  });

  const startDraft = async (req: Request, res: Response, mode: "own" | "third_party"): Promise<void> => {
    const body = req.body as Record<string, string | undefined>;
    const trust = req.trust;
    if (!trust) {
      res.redirect("/join?next=%2Fsubmit");
      return;
    }
    const evidenceUrls = (body.evidence ?? "")
      .split(/\r?\n/)
      .map((s) => s.trim())
      .filter((s) => s.startsWith("https://"));
    try {
      const result = await runCheck(
        { db, clock, checker: deps.checker, coingecko: deps.coingecko },
        {
          mode,
          text: body.text ?? "",
          submitter: trust,
          sourceAuthor: body.author ?? null,
          sourceUrl: body.url ?? null,
          sourcePostedAt: body.posted ?? null,
          evidenceUrls,
        },
      );
      res.redirect(`/draft/${result.draftId}?token=${encodeURIComponent(result.draftToken)}`);
    } catch (error) {
      const message = error instanceof IntakeError ? error.message : "The check is not available right now.";
      const status = error instanceof IntakeError ? error.status : 502;
      res.status(status).send(layout({ title: "Check", trust, mock, body: errorBody(message) }));
    }
  };

  router.post("/submit/own", (req, res, next) => {
    startDraft(req, res, "own").catch(next);
  });
  router.post("/submit/third", (req, res, next) => {
    startDraft(req, res, "third_party").catch(next);
  });

  router.get("/draft/:id", async (req, res, next) => {
    try {
      const draft = await findDraft(db, String(req.params.id));
      if (!draft) {
        res.status(404).send(errorPage(404, "That draft does not exist.", req.trust));
        return;
      }
      const token = typeof req.query.token === "string" ? req.query.token : "";
      const candidates = JSON.parse(draft.candidatesJson) as DraftCandidateView[];
      res.send(
        layout({
          title: "Check the claim",
          trust: req.trust,
          mock,
          body: draftPage({
            draftId: draft.id,
            token,
            mode: draft.mode,
            candidates,
            check: {
              model: draft.checkModel ?? "unknown",
              promptVersion: draft.promptVersion ?? "unknown",
              ms: draft.checkMs ?? 0,
            },
            droppedNotInSource: 0,
          }),
        }),
      );
    } catch (error) {
      next(error);
    }
  });

  router.post("/draft/:id/confirm", async (req, res, next) => {
    try {
      const trust = req.trust;
      if (!trust) {
        res.redirect("/join");
        return;
      }
      const body = req.body as Record<string, string | string[] | undefined>;
      const rawPicks = body.pick;
      const indexes = (Array.isArray(rawPicks) ? rawPicks : rawPicks ? [rawPicks] : [])
        .map((value) => Number(value))
        .filter((value) => Number.isInteger(value) && value >= 0);
      if (indexes.length === 0) {
        res.status(422).send(layout({ title: "Confirm", trust, mock, body: errorBody("Pick at least one claim to validate.") }));
        return;
      }
      const picks = indexes.map((index) => ({
        index,
        assetId: typeof body[`asset_${index}`] === "string" ? (body[`asset_${index}`] as string) || undefined : undefined,
      }));
      try {
        const result = await confirmDraft(
          { db, clock, baseUrl: config.baseUrl },
          { draftId: String(req.params.id), token: typeof body.token === "string" ? body.token : "", picks, submitter: trust },
        );
        const url = result.claims[0]?.url ?? "/";
        res.redirect(url.startsWith(config.baseUrl) ? url.slice(config.baseUrl.length) || "/" : "/");
      } catch (error) {
        const message = error instanceof IntakeError ? error.message : "That did not work.";
        res.status(422).send(layout({ title: "Confirm", trust, mock, body: errorBody(message) }));
      }
    } catch (error) {
      next(error);
    }
  });

  router.get("/c/:id", async (req, res, next) => {
    try {
      const claim = await findClaim(db, String(req.params.id));
      if (!claim || claim.status === "hidden") {
        res.status(404).send(errorPage(404, "That claim does not exist.", req.trust));
        return;
      }
      const claimant = await findTrustById(db, claim.claimantTrustId);
      const source = claim.sourceId ? await findSource(db, claim.sourceId) : null;
      const rawVotes = await listVotes(db, claim.id);
      const votes = [];
      for (const v of rawVotes) {
        const t = await findTrustById(db, v.trustId);
        votes.push({
          trustId: v.trustId,
          handle: t?.handle ?? v.trustId,
          kind: t?.kind ?? "person",
          label: t?.label ?? null,
          side: v.side,
          reason: v.reason,
          createdAt: v.createdAt,
        });
      }
      const t = await tally(db, claim.id);
      const total = t.rightWeightBp + t.wrongWeightBp;
      const settlement = await findActiveSettlement(db, claim.id);
      const receipt = await findReceiptByClaim(db, claim.id);
      const myVote = req.trust ? (rawVotes.find((v) => v.trustId === req.trust!.id) ?? null) : null;
      const rule = claim.rule as Record<string, unknown> | null;
      const ruleText = (() => {
        if (!claim.resolver) return "";
        const resolver = getResolver(claim.resolver);
        if (!resolver) return "";
        try {
          return resolver.describe(claim.rule);
        } catch {
          return "";
        }
      })();

      let price: number | null = null;
      const r = claim.rule as { asset?: { type?: string; id?: string } } | null;
      if (claim.kind === "crypto_price" && r?.asset?.type === "coingecko_id" && r.asset.id) {
        try {
          const prices = await deps.coingecko.simplePrice([r.asset.id]);
          price = prices[r.asset.id] ?? null;
        } catch {
          price = null;
        }
      }

      res.send(
        layout({
          title: claim.statement,
          trust: req.trust,
          mock,
          indexable: claim.indexable === 1,
          body: claimPage({
            claim: { ...claim, rule: { ...(rule ?? {}), text: ruleText } },
            claimant,
            source: source
              ? { url: source.url, authorHandle: source.authorHandle, snapshotSha256: source.snapshotSha256 }
              : null,
            evidence: await listEvidence(db, claim.id),
            votes,
            tally: {
              rightVotes: t.rightVotes,
              wrongVotes: t.wrongVotes,
              shareRightBp: total === 0 ? null : Math.floor((t.rightWeightBp * 10000) / total),
            },
            settlement: settlement
              ? { outcome: settlement.outcome, decidedAt: settlement.decidedAt, evidence: settlement.evidence }
              : null,
            receipt: receipt
              ? {
                  id: receipt.id,
                  anchorStatus: receipt.anchorStatus,
                  txSignature: receipt.txSignature,
                  sha256: receipt.sha256,
                }
              : null,
            explorerUrl:
              receipt?.txSignature && receipt.anchorStatus === "anchored"
                ? explorerUrl(receipt.cluster, receipt.txSignature)
                : null,
            preview: claim.status === "open" ? await votePreview(db, claim) : null,
            price,
            myVote: myVote ? { side: myVote.side } : null,
            trust: req.trust,
            now: clock.now(),
          }),
        }),
      );
    } catch (error) {
      next(error);
    }
  });

  router.post("/c/:id/vote", async (req, res, next) => {
    try {
      const trust = req.trust;
      if (!trust) {
        res.redirect(`/join?next=${encodeURIComponent(`/c/${String(req.params.id)}`)}`);
        return;
      }
      const claim = await findClaim(db, String(req.params.id));
      if (!claim) {
        res.status(404).send(errorPage(404, "That claim does not exist.", trust));
        return;
      }
      const body = req.body as { side?: string; reason?: string };
      try {
        if (body.side !== "right" && body.side !== "wrong") {
          throw new IntakeError(400, "bad_side", "Choose right or wrong.");
        }
        await castVote(
          { db, clock, scoreProvider: deps.scoreProvider },
          { claim, voter: trust, side: body.side, reason: body.reason ?? null },
        );
        res.redirect(`/c/${claim.id}`);
      } catch (error) {
        const message = error instanceof IntakeError ? error.message : "That did not work.";
        const status = error instanceof IntakeError ? error.status : 500;
        res.status(status).send(layout({ title: "Position", trust, mock, body: errorBody(message, `/c/${claim.id}`, "Back to the claim") }));
      }
    } catch (error) {
      next(error);
    }
  });

  router.get("/u/:id", async (req, res, next) => {
    try {
      const trust = await resolveTrust(db, String(req.params.id));
      if (!trust) {
        res.status(404).send(errorPage(404, "No Trust ID with that name.", req.trust));
        return;
      }
      const events = await listScoreEvents(db, trust.id);
      const score = scoreView(trust.id, events);
      const rows: EventRowView[] = [];
      for (const e of events.filter((ev) => ev.kind === "position" || ev.kind === "claimant")) {
        const claim = e.claimId ? await findClaim(db, e.claimId) : null;
        const receipt = e.claimId ? await findReceiptByClaim(db, e.claimId) : null;
        const vote = e.claimId ? await findVote(db, e.claimId, trust.id) : null;
        rows.push({
          date: e.createdAt,
          claimId: e.claimId ?? "",
          statement: claim?.statement ?? "",
          side: e.kind === "claimant" ? "maker" : (vote?.side ?? null),
          shareBp: e.shareBp,
          result: e.result,
          deltaCp: e.deltaCp,
          receiptId: receipt?.id ?? null,
        });
      }
      rows.reverse();
      const misses = [...rows].filter((r) => r.deltaCp < 0).sort((a, b) => a.deltaCp - b.deltaCp).slice(0, 5);
      res.send(
        layout({
          title: `@${trust.handle}`,
          trust: req.trust,
          mock,
          body: profilePage({ trust, score, events: rows, misses, own: req.trust?.id === trust.id }),
        }),
      );
    } catch (error) {
      next(error);
    }
  });

  router.get("/board", async (req, res, next) => {
    try {
      const kind = typeof req.query.kind === "string" ? req.query.kind : "all";
      const rows = (await allScoreRows(deps)).filter((r) => kind === "all" || r.trust.kind === kind);
      res.send(
        layout({
          title: "Board",
          trust: req.trust,
          mock,
          body: boardPage({
            ranked: rows.filter((r) => r.score.ranked),
            unranked: rows.filter((r) => !r.score.ranked),
            kind,
          }),
        }),
      );
    } catch (error) {
      next(error);
    }
  });

  router.get("/verify/:id", async (req, res, next) => {
    try {
      const receipt = await findReceipt(db, String(req.params.id));
      if (!receipt) {
        res.status(404).send(errorPage(404, "No record with that id.", req.trust));
        return;
      }
      const send = (memo: string | null): void => {
        const verification = verifyRecord(receipt.recordJson, memo, receipt.id);
        res.send(
          layout({
            title: `Verify ${receipt.id}`,
            trust: req.trust,
            mock,
            body: verifyPage({
              receiptId: receipt.id,
              sha256: receipt.sha256,
              memo,
              cluster: receipt.cluster,
              txSignature: receipt.txSignature,
              explorerUrl: receipt.txSignature ? explorerUrl(receipt.cluster, receipt.txSignature) : null,
              verification,
            }),
          }),
        );
      };
      if (!receipt.txSignature) {
        send(null);
        return;
      }
      let memo: string | null = null;
      try {
        const read = await deps.anchor.read(receipt.txSignature);
        memo = read.memo;
      } catch {
        memo = null;
      }
      send(memo);
    } catch (error) {
      next(error);
    }
  });

  router.get("/about", (req, res) => {
    res.send(layout({ title: "About", trust: req.trust, mock, body: aboutPage() }));
  });

  const googleClientId = config.googleClientId || undefined;
  /** Google's button runs in a popup and checks the page origin, which the default helmet headers block. */
  const allowGoogleButton = (res: Response): void => {
    if (!googleClientId) return;
    res.setHeader("Cross-Origin-Opener-Policy", "same-origin-allow-popups");
    res.setHeader("Referrer-Policy", "strict-origin-when-cross-origin");
  };
  const safeNext = (value: unknown): string =>
    typeof value === "string" && value.startsWith("/") && !value.startsWith("//") ? value : "/";

  // Sign out: clears the session cookie and goes home. POST so a link or image
  // on another site cannot sign a visitor out; GET also works for a plain link.
  const signOut = (_req: Request, res: Response): void => {
    clearTrustCookie(res, config.baseUrl.startsWith("https://"));
    res.redirect(303, "/");
  };
  router.post("/logout", signOut);
  router.get("/logout", signOut);

  router.get("/join", (req, res) => {
    const next = typeof req.query.next === "string" ? req.query.next : "/";
    allowGoogleButton(res);
    res.send(layout({ title: "Join", trust: null, mock, body: joinPage({ next, googleClientId }) }));
  });

  router.post("/auth/google-web", async (req, res, next) => {
    try {
      const body = (req.body ?? {}) as { credential?: unknown; next?: unknown };
      const target = safeNext(body.next);
      const credential = typeof body.credential === "string" ? body.credential.trim() : "";
      const fail = (status: number, message: string): void => {
        allowGoogleButton(res);
        res
          .status(status)
          .send(layout({ title: "Join", trust: null, mock, body: joinPage({ next: target, error: message, googleClientId }) }));
      };
      if (!credential) {
        fail(400, "Google sign in did not send a token. Try again.");
        return;
      }
      try {
        const { trust } = await googleSignIn(deps, credential);
        setTrustCookie(res, trust.id, config.sessionSecret, config.baseUrl.startsWith("https://"));
        res.redirect(target);
      } catch (error) {
        if (isAuthError(error)) {
          fail(error.status, error.message);
          return;
        }
        throw error;
      }
    } catch (error) {
      next(error);
    }
  });

  router.post("/join", async (req, res, next) => {
    try {
      const body = req.body as { handle?: string; next?: string };
      const handle = normalizeHandle(body.handle ?? "");
      const next = typeof body.next === "string" && body.next.startsWith("/") ? body.next : "/";
      if (!isValidHandle(handle)) {
        res.status(400).send(
          layout({
            title: "Join",
            trust: null,
            mock,
            body: joinPage({ next, googleClientId, error: "A handle is 3 to 20 characters: letters, numbers, underscore." }),
          }),
        );
        return;
      }
      if (await findTrustByHandle(db, handle)) {
        res.status(409).send(
          layout({ title: "Join", trust: null, mock, body: joinPage({ next, googleClientId, error: "That handle is taken." }) }),
        );
        return;
      }
      const trust = await createTrustId(db, { kind: "person", handle, now: iso(clock.now()) });
      setTrustCookie(res, trust.id, config.sessionSecret, config.baseUrl.startsWith("https://"));
      res.redirect(next);
    } catch (error) {
      next(error);
    }
  });

  return router;
}

void (null as unknown as NextFunction);
