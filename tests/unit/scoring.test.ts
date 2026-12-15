import { describe, expect, it } from "vitest";

import {
  changeForVote,
  crowdShareBp,
  displayScoreCp,
  buildSettlementEvents,
  participationDelta,
  scoreView,
  voteWeightBp,
} from "../../src/scoring/basicScore.js";
import { createBasicScoreProvider } from "../../src/scoring/provider.js";
import { wilson } from "../../src/scoring/wilson.js";
import type { ScoreEvent, SettlementInput } from "../../src/core/types.js";

/** One position or claimant event with the fields the score maths reads. */
function scoreEvent(overrides: Partial<ScoreEvent> = {}): ScoreEvent {
  return {
    trustId: "T-A",
    claimId: "C-1",
    settlementId: null,
    kind: "position",
    track: "prediction",
    result: "right",
    shareBp: 5000,
    deltaCp: 0,
    method: "basic-score-v1",
    day: "2026-12-15",
    createdAt: "2026-12-15T12:00:00.000Z",
    ...overrides,
  };
}

/** The PRD 7.5 four-voter claim. */
function prdSettlementInput(outcome: "right" | "wrong" | "void"): SettlementInput {
  return {
    claimId: "C-PRD-75",
    claimantTrustId: "T-MAKER",
    outcome,
    track: "prediction",
    decidedAt: "2026-12-15T20:00:00.000Z",
    decisiveAt: null,
    shareRightAtCloseBp: 6250,
    votes: [
      { trustId: "T-A", side: "right", votedAt: "2026-12-15T10:00:00.000Z", weightBp: 10000, shareBpAtVote: 5000 },
      { trustId: "T-B", side: "right", votedAt: "2026-12-15T11:00:00.000Z", weightBp: 10000, shareBpAtVote: 6000 },
      { trustId: "T-C", side: "wrong", votedAt: "2026-12-15T12:00:00.000Z", weightBp: 10000, shareBpAtVote: 3333 },
      { trustId: "T-D", side: "right", votedAt: "2026-12-15T13:00:00.000Z", weightBp: 10000, shareBpAtVote: 5714 },
    ],
    day: "2026-12-15",
  };
}

describe("U-01 crowd share at the moment of a vote (PRD 7.2, 7.5)", () => {
  it("gives 5000, 6000, 3333, 5714 for the four PRD 7.5 votes", () => {
    // Running weights before each vote, all votes weight 10000.
    expect(crowdShareBp(0, 0)).toBe(5000); // A, first vote
    expect(crowdShareBp(10000, 0)).toBe(6000); // B, one right before
    // C votes wrong, so the first argument is the wrong side's weight (0).
    expect(crowdShareBp(0, 20000)).toBe(3333); // C, two right before, voting wrong
    expect(crowdShareBp(20000, 10000)).toBe(5714); // D, 2 right + 1 wrong before
  });

  it("gives 6250 for share_right_at_close with all four votes", () => {
    expect(crowdShareBp(30000, 10000)).toBe(6250);
  });
});

describe("U-02 score change when a claim settles (PRD 7.3)", () => {
  it("matches the PRD 7.5 deltas when the outcome is right", () => {
    expect(changeForVote("right", "right", 5000)).toBe(1000); // A
    expect(changeForVote("right", "right", 6000)).toBe(800); // B
    expect(changeForVote("wrong", "right", 3333)).toBe(-667); // C
    expect(changeForVote("right", "right", 5714)).toBe(857); // D
    expect(changeForVote("right", "right", 6250)).toBe(750); // claim maker
  });

  it("matches the PRD 7.5 deltas when the outcome is wrong", () => {
    expect(changeForVote("right", "wrong", 5000)).toBe(-1000); // A
    expect(changeForVote("right", "wrong", 6000)).toBe(-1200); // B
    expect(changeForVote("wrong", "wrong", 3333)).toBe(1333); // C
    expect(changeForVote("right", "wrong", 5714)).toBe(-1143); // D
    expect(changeForVote("right", "wrong", 6250)).toBe(-1250); // claim maker
  });

  it("matches the deck slide 9 checks at shares 95, 50 and 20 percent", () => {
    expect(changeForVote("right", "right", 9500)).toBe(100);
    expect(changeForVote("right", "wrong", 9500)).toBe(-1900);
    expect(changeForVote("right", "right", 5000)).toBe(1000);
    expect(changeForVote("right", "wrong", 5000)).toBe(-1000);
    expect(changeForVote("right", "right", 2000)).toBe(1600);
    expect(changeForVote("right", "wrong", 2000)).toBe(-400);
  });
});

describe("U-03 shown score (PRD 7.4, 7.5)", () => {
  it("gives 100186 for voter A after one right claim plus participation", () => {
    const events = [
      scoreEvent({ deltaCp: 1000, result: "right" }),
      scoreEvent({ kind: "participation", track: "participation", result: null, deltaCp: 20 }),
    ];
    // START + trunc(1000 * 1 / 6) + 20 = 100000 + 166 + 20
    expect(displayScoreCp(events)).toBe(100186);
  });

  it("gives 104000 for S = +6000 over n = 10", () => {
    const events = Array.from({ length: 10 }, () =>
      scoreEvent({ deltaCp: 600, result: "right" }),
    );
    // 100000 + trunc(6000 * 10 / 15) = 100000 + 4000
    expect(displayScoreCp(events)).toBe(104000);
  });

  it("floors a large negative sum at 10000", () => {
    // S = -120000 over n = 60: trunc(-120000 * 60 / 65) = -110769, below the floor.
    const events = Array.from({ length: 60 }, () =>
      scoreEvent({ deltaCp: -2000, result: "wrong" }),
    );
    expect(displayScoreCp(events)).toBe(10000);
  });
});

describe("U-04 vote weight (PRD 7.4)", () => {
  it("is 10000 below MIN_SETTLED", () => {
    expect(voteWeightBp(200000, 9)).toBe(10000);
  });

  it("rises with the shown score once ranked", () => {
    expect(voteWeightBp(110000, 10)).toBe(15000);
    expect(voteWeightBp(120000, 10)).toBe(20000);
    expect(voteWeightBp(99000, 10)).toBe(10000);
  });
});

describe("U-05 Wilson range (PRD 7.4)", () => {
  it("gives about 39.7 percent to 89.2 percent for 7 of 10", () => {
    const range = wilson(7, 10);
    expect(range).not.toBeNull();
    expect(range!.low).toBeCloseTo(0.397, 2);
    expect(range!.high).toBeCloseTo(0.892, 2);
    expect(Math.abs(range!.low - 0.397)).toBeLessThan(0.005);
    expect(Math.abs(range!.high - 0.892)).toBeLessThan(0.005);
  });

  it("gives null for 0 of 0", () => {
    expect(wilson(0, 0)).toBeNull();
  });
});

describe("void and late votes (PRD 7.3 rows 3 and 6)", () => {
  it("returns no events at all for a void outcome", () => {
    expect(buildSettlementEvents(prdSettlementInput("void"))).toEqual([]);
  });

  it("marks a vote at decisive_at as late, delta 0, and keeps it out of n", () => {
    const input: SettlementInput = {
      claimId: "C-LATE",
      claimantTrustId: "T-MAKER",
      outcome: "right",
      track: "prediction",
      decidedAt: "2026-12-15T20:00:00.000Z",
      decisiveAt: "2026-12-15T12:00:00.000Z",
      shareRightAtCloseBp: 5000,
      votes: [
        { trustId: "T-EARLY", side: "right", votedAt: "2026-12-15T10:00:00.000Z", weightBp: 10000, shareBpAtVote: 5000 },
        { trustId: "T-LATE", side: "right", votedAt: "2026-12-15T12:00:00.000Z", weightBp: 10000, shareBpAtVote: 6000 },
      ],
      day: "2026-12-15",
    };

    const events = buildSettlementEvents(input);
    const late = events.find((event) => event.trustId === "T-LATE");
    expect(late).toBeDefined();
    expect(late!.result).toBe("late");
    expect(late!.deltaCp).toBe(0);

    // Only the early position and the claimant count: S = 1000 + 1000, n = 2.
    const view = scoreView("T-EARLY", events);
    expect(view.n).toBe(2);
    expect(view.displayCp).toBe(100000 + Math.trunc((2000 * 2) / 7)); // 100571
  });

  it("builds voter events as position and one claimant event with the close share", () => {
    const input = prdSettlementInput("right");
    input.track = "fact";
    const events = buildSettlementEvents(input);
    expect(events).toHaveLength(5);
    const claimant = events.filter((event) => event.kind === "claimant");
    expect(claimant).toHaveLength(1);
    expect(claimant[0]!.trustId).toBe("T-MAKER");
    expect(claimant[0]!.shareBp).toBe(6250);
    expect(claimant[0]!.deltaCp).toBe(750);
    expect(claimant[0]!.track).toBe("fact");
    expect(claimant[0]!.method).toBe("basic-score-v1");
    expect(claimant[0]!.createdAt).toBe("2026-12-15T20:00:00.000Z");
    for (const event of events.filter((e) => e.kind === "position")) {
      expect(event.result).toBe("right");
    }
  });
});

describe("participation cap (PRD 7.1 row 8)", () => {
  it("gives 20 cp until the daily cap of 100 is reached", () => {
    expect(participationDelta(0)).toBe(20);
    expect(participationDelta(80)).toBe(20);
    expect(participationDelta(90)).toBe(10);
    expect(participationDelta(100)).toBe(0);
    expect(participationDelta(140)).toBe(0);
  });
});

describe("provider wiring", () => {
  it("computes score and vote weight from loaded events", async () => {
    const events = Array.from({ length: 10 }, () =>
      scoreEvent({ deltaCp: 600, result: "right" }),
    );
    const provider = createBasicScoreProvider((trustId) =>
      trustId === "T-A" ? events : [],
    );
    expect(provider.id).toBe("basic-score-v1");
    expect((await provider.getScore("T-A")).displayCp).toBe(104000);
    expect((await provider.getScore("T-A")).n).toBe(10);
    expect((await provider.getScore("T-A")).ranked).toBe(true);
    expect(await provider.getVoteWeightBp("T-A")).toBe(12000); // 10000 + 4000 * 10000 / 20000
    expect(await provider.getVoteWeightBp("T-UNKNOWN")).toBe(10000);
    expect(provider.onSettlement(prdSettlementInput("right"))).toHaveLength(5);
  });
});
