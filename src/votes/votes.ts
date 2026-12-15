import type { Db } from "../db/db.js";
import type { Clock } from "../core/clock.js";
import { iso, utcDay } from "../core/clock.js";
import type { Claim, ScoreProvider, Side, TrustId, Vote } from "../core/types.js";
import { findVote, insertScoreEvents, insertVote, participationToday, tally } from "../db/repo/voting.js";
import { crowdShareBp, participationDelta, METHOD } from "../scoring/basicScore.js";
import { IntakeError } from "../claims/intake.js";

export interface VoteDeps {
  db: Db;
  clock: Clock;
  scoreProvider: ScoreProvider;
}

export interface VoteResult {
  vote: Vote;
  tally: { rightVotes: number; wrongVotes: number; rightWeightBp: number; wrongWeightBp: number; shareRightBp: number | null };
}

export async function castVote(
  deps: VoteDeps,
  input: { claim: Claim; voter: TrustId; side: Side; reason?: string | null },
): Promise<VoteResult> {
  const { db, clock, scoreProvider } = deps;
  const now = clock.now();
  const claim = input.claim;
  if (claim.status === "hidden") throw new IntakeError(404, "not_found", "That claim does not exist.");
  if (claim.status !== "open" || claim.closesAt <= iso(now)) {
    throw new IntakeError(409, "positions_closed", "Positions are closed for this claim.");
  }
  if (claim.claimantTrustId === input.voter.id) {
    throw new IntakeError(403, "own_claim", "You cannot take a position on your own claim.");
  }
  if (await findVote(db, claim.id, input.voter.id)) {
    throw new IntakeError(409, "duplicate_position", "You already took a position on this claim.");
  }
  const reason = input.reason ? String(input.reason).slice(0, 200) : null;
  const weightBp = await scoreProvider.getVoteWeightBp(input.voter.id);
  const day = utcDay(now);
  const vote = await db.transaction(async (tx) => {
    const before = await tally(tx, claim.id);
    // share_bp_at_vote is the crowd share on the voter's own side (PRD 7.2).
    const share =
      input.side === "right"
        ? crowdShareBp(before.rightWeightBp, before.wrongWeightBp)
        : crowdShareBp(before.wrongWeightBp, before.rightWeightBp);
    const inserted = await insertVote(tx, {
      claimId: claim.id,
      trustId: input.voter.id,
      side: input.side,
      weightBp,
      shareBpAtVote: share,
      reason,
      createdAt: iso(now),
    });
    const part = participationDelta(await participationToday(tx, input.voter.id, day));
    if (part > 0) {
      await insertScoreEvents(tx, [
        {
          trustId: input.voter.id,
          claimId: claim.id,
          settlementId: null,
          kind: "participation",
          track: "participation",
          result: null,
          shareBp: null,
          deltaCp: part,
          method: METHOD,
          day,
          createdAt: iso(now),
        },
      ]);
    }
    return inserted;
  });
  const after = await tally(db, claim.id);
  const total = after.rightWeightBp + after.wrongWeightBp;
  return {
    vote,
    tally: {
      ...after,
      shareRightBp: total === 0 ? null : Math.floor((after.rightWeightBp * 10000) / total),
    },
  };
}

/** Preview of what a position can do, shown before the click (PRD F6). */
export async function votePreview(
  db: Db,
  claim: Claim,
): Promise<{ riseCp: number; dropCp: number; shareBp: number }> {
  const t = await tally(db, claim.id);
  const share = crowdShareBp(t.rightWeightBp, t.wrongWeightBp);
  return {
    riseCp: Math.floor((2000 * (10000 - share) + 5000) / 10000),
    dropCp: Math.floor((2000 * share + 5000) / 10000),
    shareBp: share,
  };
}
