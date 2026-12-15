import { Router, type Request, type Response, type NextFunction } from "express";
import type { Config } from "../config.js";
import type { Db } from "../db/db.js";
import type { Clock } from "../core/clock.js";
import { iso } from "../core/clock.js";
import type { Anchor, Checker, Claim, ScoreProvider, TrustId, TrustReceipt } from "../core/types.js";
import type { CoinGeckoClient } from "../coingecko/client.js";
import { findClaim, findSource, listClaims, listEvidence } from "../db/repo/claims.js";
import {
  findTrustByGoogleSub,
  findTrustByHandle,
  findTrustById,
  setTrustGoogleSub,
} from "../db/repo/trustIds.js";
import { findActiveSettlement, listScoreEvents, listVotes, tally } from "../db/repo/voting.js";
import { findReceipt, findReceiptByClaim } from "../db/repo/receipts.js";
import { findLatestTrustReceipt } from "../db/repo/trustReceipts.js";
import { IntakeError, runCheck } from "../claims/intake.js";
import { confirmDraft } from "../claims/confirm.js";
import { castVote } from "../votes/votes.js";
import { buildMemo } from "../receipts/verify.js";
import { anchorTrustReceipt, trustReceiptMatches } from "../receipts/trustReceipt.js";
import { parseCookies, setTrustCookie } from "../identity/session.js";
import { SolanaAuthError, newSolanaNonce, signInWithSolana, verifySolanaSignIn } from "../identity/solana.js";
import { GoogleAuthError, signInWithGoogle, verifyGoogleIdToken } from "../identity/google.js";
import { FirebaseAuthError, isFirebaseIdToken, verifyFirebaseIdToken } from "../identity/firebase.js";
import { getStats } from "./stats.js";
import { listTrustIds } from "../db/repo/trustIds.js";
import { scoreView } from "../scoring/basicScore.js";

export interface AppDeps {
  config: Config;
  db: Db;
  clock: Clock;
  checker: Checker;
  coingecko: CoinGeckoClient;
  anchor: Anchor;
  scoreProvider: ScoreProvider;
  mock: boolean;
  /** Fetch used for Google tokeninfo and Firebase public keys. Tests inject a fake so nothing hits the network. */
  googleFetch?: typeof fetch;
}

export function explorerUrl(cluster: string, signature: string): string {
  const suffix = cluster === "mainnet-beta" ? "" : `?cluster=${cluster}`;
  return `https://explorer.solana.com/tx/${signature}${suffix}`;
}

export async function resolveTrust(db: Db, idOrHandle: string): Promise<TrustId | null> {
  return (await findTrustById(db, idOrHandle)) ?? findTrustByHandle(db, idOrHandle);
}

/** Same admin check as the admin routes (cwt_admin cookie), plus an x-admin-token header for API calls. */
export function isAdminRequest(req: Request, adminToken: string): boolean {
  const cookies = parseCookies(req.headers.cookie);
  if (cookies.cwt_admin !== undefined && cookies.cwt_admin === adminToken) return true;
  const header = req.get("x-admin-token");
  return header !== undefined && header === adminToken;
}

function serializeTrustReceipt(receipt: TrustReceipt): Record<string, unknown> {
  return {
    id: receipt.id,
    trust_id: receipt.trustId,
    sha256: receipt.sha256,
    memo: receipt.memo,
    signature: receipt.signature,
    slot: receipt.slot,
    status: receipt.status,
    created_at: receipt.createdAt,
  };
}

export function requireTrust(req: Request, res: Response): TrustId | null {
  if (!req.trust) {
    res.status(401).json({
      error: {
        code: "no_identity",
        message: req.apiKeyUsed ? "That API key is not valid." : "Pick a handle first.",
      },
    });
    return null;
  }
  return req.trust;
}

export function handleApiError(error: unknown, res: Response, next: NextFunction): void {
  if (error instanceof IntakeError) {
    res.status(error.status).json({ error: { code: error.code, message: error.message, ...error.extra } });
    return;
  }
  next(error);
}

/**
 * Verifies a Google or Firebase ID token and returns the linked (or new) Trust ID.
 * Shared by the API and web routes. A token whose iss names a Firebase project
 * goes to the Firebase verifier; anything else goes to Google tokeninfo.
 */
export async function googleSignIn(deps: AppDeps, idToken: string): Promise<{ trust: TrustId; created: boolean }> {
  const identity = isFirebaseIdToken(idToken)
    ? await verifyFirebaseToken(deps, idToken)
    : await verifyGoogleIdToken(idToken, {
        clientId: deps.config.googleClientId || undefined,
        fetchImpl: deps.googleFetch,
        nowMs: deps.clock.now().getTime(),
      });
  return signInWithGoogle(deps.db, identity, iso(deps.clock.now()));
}

async function verifyFirebaseToken(deps: AppDeps, idToken: string) {
  const projectId = deps.config.firebaseProjectId;
  if (!projectId) {
    throw new FirebaseAuthError(
      "firebase_not_configured",
      "Firebase sign in is not configured on this server.",
    );
  }
  return verifyFirebaseIdToken(idToken, {
    projectId,
    fetchImpl: deps.googleFetch,
    now: deps.clock.now(),
  });
}

/** True for errors the auth routes turn into a JSON error response with a status. */
export function isAuthError(error: unknown): error is GoogleAuthError | FirebaseAuthError {
  return error instanceof GoogleAuthError || error instanceof FirebaseAuthError;
}

export function apiRouter(deps: AppDeps): Router {
  const router = Router();
  const { db, clock, config } = deps;

  router.get("/healthz", (_req, res) => {
    res.json({
      ok: true,
      version: process.env.npm_package_version ?? "0.1.0",
      mock: deps.mock,
      cluster: config.solanaCluster,
    });
  });

  router.get("/stats", (_req, res, next) => {
    getStats(db)
      .then((stats) => res.json(stats))
      .catch(next);
  });

  router.post("/claims/check", async (req, res, next) => {
    try {
      const trust = requireTrust(req, res);
      if (!trust) return;
      const body = req.body as Record<string, unknown>;
      const mode = body.mode === "third_party" ? "third_party" : "own";
      const text = typeof body.text === "string" ? body.text : "";
      const result = await runCheck(
        { db, clock, checker: deps.checker, coingecko: deps.coingecko },
        {
          mode,
          text,
          submitter: trust,
          sourceAuthor: typeof body.source_author === "string" ? body.source_author : null,
          sourceUrl: typeof body.source_url === "string" ? body.source_url : null,
          sourcePostedAt: typeof body.source_posted_at === "string" ? body.source_posted_at : null,
          chosenAssetId: typeof body.asset_id === "string" ? body.asset_id : undefined,
          evidenceUrls: Array.isArray(body.evidence_urls)
            ? (body.evidence_urls as unknown[]).filter((u): u is string => typeof u === "string")
            : [],
        },
      );
      res.status(201).json({
        draft_id: result.draftId,
        draft_token: result.draftToken,
        candidates: result.candidates,
        dropped_not_in_source: result.droppedNotInSource,
        check: result.check,
      });
    } catch (error) {
      handleApiError(error, res, next);
    }
  });

  router.post("/drafts/:id/confirm", async (req, res, next) => {
    try {
      const trust = requireTrust(req, res);
      if (!trust) return;
      const body = req.body as { token?: string; picks?: Array<{ index?: number; asset_id?: string }> };
      if (!body.token) throw new IntakeError(403, "bad_token", "That draft link is not valid.");
      const picks = (body.picks ?? []).map((p) => ({ index: Number(p.index), assetId: p.asset_id }));
      if (picks.length === 0) throw new IntakeError(422, "no_picks", "Choose at least one claim.");
      const result = await confirmDraft(
        { db, clock, baseUrl: config.baseUrl },
        { draftId: String(req.params.id), token: body.token, picks, submitter: trust },
      );
      res.status(201).json({ claims: result.claims });
    } catch (error) {
      handleApiError(error, res, next);
    }
  });

  router.get("/claims", async (req, res, next) => {
    try {
      const status = typeof req.query.status === "string" ? req.query.status : "open";
      const limit = Math.min(Number(req.query.limit ?? 50) || 50, 200);
      const claims = await listClaims(db, {
        status: status === "all" ? ["open", "settled", "void"] : (status as "open" | "settled" | "void"),
        limit,
      });
      res.json({
        claims: claims.map((c) => ({
          id: c.id,
          status: c.status,
          statement: c.statement,
          rule: c.rule,
          resolver: c.resolver,
          closes_at: c.closesAt,
          end_at: c.endAt,
          claimant: c.claimantTrustId,
          origin: c.origin,
        })),
      });
    } catch (error) {
      next(error);
    }
  });

  router.get("/claims/:id", async (req, res, next) => {
    try {
      const claim = await findClaim(db, String(req.params.id));
      if (!claim || claim.status === "hidden") {
        res.status(404).json({ error: { code: "not_found", message: "That claim does not exist." } });
        return;
      }
      const t = await tally(db, claim.id);
      const total = t.rightWeightBp + t.wrongWeightBp;
      res.json({
        claim,
        tally: { ...t, shareRightBp: total === 0 ? null : Math.floor((t.rightWeightBp * 10000) / total) },
        positions: await listVotes(db, claim.id),
        settlement: await findActiveSettlement(db, claim.id),
        receipt: await findReceiptByClaim(db, claim.id),
        evidence: await listEvidence(db, claim.id),
      });
    } catch (error) {
      next(error);
    }
  });

  router.post("/claims/:id/votes", async (req, res, next) => {
    try {
      const trust = requireTrust(req, res);
      if (!trust) return;
      const claim = await findClaim(db, String(req.params.id));
      if (!claim || claim.status === "hidden") {
        throw new IntakeError(404, "not_found", "That claim does not exist.");
      }
      const body = req.body as { side?: string; reason?: string };
      if (body.side !== "right" && body.side !== "wrong") {
        throw new IntakeError(400, "bad_side", "Choose right or wrong.");
      }
      const result = await castVote(
        { db, clock, scoreProvider: deps.scoreProvider },
        { claim, voter: trust, side: body.side, reason: body.reason ?? null },
      );
      res.status(201).json({ vote: result.vote, tally: result.tally });
    } catch (error) {
      handleApiError(error, res, next);
    }
  });

  router.get("/trust/:id", async (req, res, next) => {
    try {
      const trust = await resolveTrust(db, String(req.params.id));
      if (!trust) {
        res.status(404).json({ error: { code: "not_found", message: "No Trust ID with that name." } });
        return;
      }
      const events = await listScoreEvents(db, trust.id);
      const score = scoreView(trust.id, events);
      res.json({
        trust_id: trust.id,
        handle: trust.handle,
        kind: trust.kind,
        label: trust.label,
        score: Math.round(score.displayCp / 100),
        display_cp: score.displayCp,
        settled: score.n,
        ranked: score.ranked,
        hit_rate: score.hitRate,
        range: score.range,
        breakdown: score.breakdown,
        method: "basic-score-v1",
        events,
      });
    } catch (error) {
      next(error);
    }
  });

  /** Sign in with a Solana wallet, step 1: a one-time nonce and the exact message to sign. */
  router.get("/auth/solana/nonce", (_req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.json(newSolanaNonce(config.sessionSecret, new URL(config.baseUrl).host, clock.now()));
  });

  /** Sign in with a Solana wallet, step 2: verify the signed message, find or create the Trust ID, set the cookie. */
  router.post("/auth/solana", async (req, res, next) => {
    try {
      const body = (req.body ?? {}) as { address?: unknown; message?: unknown; signature?: unknown };
      const address = await verifySolanaSignIn(body, {
        secret: config.sessionSecret,
        domain: new URL(config.baseUrl).host,
        now: clock.now(),
      });
      const { trust, created } = await signInWithSolana(db, address, iso(clock.now()));
      setTrustCookie(res, trust.id, config.sessionSecret, config.baseUrl.startsWith("https://"));
      res.json({ trust: { id: trust.id, handle: trust.handle, kind: trust.kind, solana_address: address }, created });
    } catch (error) {
      if (error instanceof SolanaAuthError) {
        res.status(error.status).json({ error: { code: error.code, message: error.message } });
        return;
      }
      handleApiError(error, res, next);
    }
  });

  /**
   * Sign in with Google. Verifies the ID token, signs in the Trust ID linked to
   * its google_sub or creates one, and sets the session cookie.
   */
  router.post("/auth/google", async (req, res, next) => {
    try {
      const body = (req.body ?? {}) as { id_token?: unknown };
      const idToken = typeof body.id_token === "string" ? body.id_token.trim() : "";
      if (!idToken) {
        throw new IntakeError(400, "missing_id_token", "Send id_token from Google sign in.");
      }
      const { trust } = await googleSignIn(deps, idToken);
      setTrustCookie(res, trust.id, config.sessionSecret, config.baseUrl.startsWith("https://"));
      res.json({ trust: { id: trust.id, handle: trust.handle, kind: trust.kind, google_sub: trust.googleSub } });
    } catch (error) {
      if (isAuthError(error)) {
        res.status(error.status).json({ error: { code: error.code, message: error.message } });
        return;
      }
      handleApiError(error, res, next);
    }
  });

  /**
   * Sets the google_sub link field on a Trust ID.
   *
   * This is a link field only. It does not verify that the caller owns the
   * Google account, and real Google sign-in (OAuth) is not built. Callers must
   * be signed in as that same Trust ID (cookie or API key) or present the
   * admin token.
   */
  router.post("/trust/:id/link-google", async (req, res, next) => {
    try {
      const trust = await resolveTrust(db, String(req.params.id));
      if (!trust) {
        throw new IntakeError(404, "not_found", "No Trust ID with that name.");
      }
      if (!isAdminRequest(req, config.adminToken)) {
        if (!req.trust) {
          throw new IntakeError(401, "no_identity", "Sign in as that Trust ID or use the admin token.");
        }
        if (req.trust.id !== trust.id) {
          throw new IntakeError(403, "forbidden", "You can only link a Google account to your own Trust ID.");
        }
      }
      const body = req.body as { google_sub?: unknown };
      const googleSub = typeof body.google_sub === "string" ? body.google_sub.trim() : "";
      if (googleSub.length === 0 || googleSub.length > 255 || /\s/.test(googleSub)) {
        throw new IntakeError(400, "bad_google_sub", "google_sub must be a non-empty string without spaces.");
      }
      const existing = await findTrustByGoogleSub(db, googleSub);
      if (existing && existing.id !== trust.id) {
        throw new IntakeError(409, "google_sub_taken", "Another Trust ID already has that google_sub.");
      }
      try {
        await setTrustGoogleSub(db, trust.id, googleSub);
      } catch (error) {
        const message = (error as Error).message ?? "";
        if (/unique|duplicate/i.test(message)) {
          throw new IntakeError(409, "google_sub_taken", "Another Trust ID already has that google_sub.");
        }
        throw error;
      }
      res.json({ trust_id: trust.id, handle: trust.handle, google_sub: googleSub });
    } catch (error) {
      handleApiError(error, res, next);
    }
  });

  /** Anchors a new score receipt for a Trust ID. Admin token only. */
  router.post("/trust/:id/anchor", async (req, res, next) => {
    try {
      if (!isAdminRequest(req, config.adminToken)) {
        throw new IntakeError(401, "admin_token_needed", "Admin token needed.");
      }
      const trust = await resolveTrust(db, String(req.params.id));
      if (!trust) {
        throw new IntakeError(404, "not_found", "No Trust ID with that name.");
      }
      const receipt = await anchorTrustReceipt(db, deps.anchor, trust.id, iso(clock.now()));
      res.status(201).json(serializeTrustReceipt(receipt));
    } catch (error) {
      handleApiError(error, res, next);
    }
  });

  /** Latest Trust ID score receipt, with a matches flag recomputed from the current record. Public read. */
  router.get("/trust/:id/receipt", async (req, res, next) => {
    try {
      const trust = await resolveTrust(db, String(req.params.id));
      if (!trust) {
        throw new IntakeError(404, "not_found", "No Trust ID with that name.");
      }
      const receipt = await findLatestTrustReceipt(db, trust.id);
      if (!receipt) {
        throw new IntakeError(404, "not_found", "No score receipt for that Trust ID yet.");
      }
      const matches = await trustReceiptMatches(db, trust.id, receipt.sha256, iso(clock.now()));
      res.json({
        ...serializeTrustReceipt(receipt),
        matches,
        explorer_url: receipt.signature ? explorerUrl(deps.anchor.cluster, receipt.signature) : null,
      });
    } catch (error) {
      handleApiError(error, res, next);
    }
  });

  router.get("/board", async (req, res, next) => {
    try {
      const kind = typeof req.query.kind === "string" ? req.query.kind : "all";
      const trusts = await listTrustIds(db);
      const rows = [];
      for (const t of trusts.filter((trust) => kind === "all" || trust.kind === kind)) {
        const score = scoreView(t.id, await listScoreEvents(db, t.id));
        rows.push({ trust: t, score });
      }
      rows.sort((a, b) => b.score.displayCp - a.score.displayCp);
      res.json({
        ranked: rows.filter((r) => r.score.ranked),
        unranked: rows.filter((r) => !r.score.ranked),
      });
    } catch (error) {
      next(error);
    }
  });

  router.get("/receipts/:id", async (req, res, next) => {
    try {
      const receipt = await findReceipt(db, String(req.params.id));
      if (!receipt) {
        res.status(404).json({ error: { code: "not_found", message: "No record with that id." } });
        return;
      }
      res.json({
        id: receipt.id,
        record: JSON.parse(receipt.recordJson) as unknown,
        sha256: receipt.sha256,
        memo: buildMemo(receipt.id, receipt.sha256),
        cluster: receipt.cluster,
        tx_signature: receipt.txSignature,
        anchor_status: receipt.anchorStatus,
        explorer_url: receipt.txSignature ? explorerUrl(receipt.cluster, receipt.txSignature) : null,
      });
    } catch (error) {
      next(error);
    }
  });

  return router;
}
