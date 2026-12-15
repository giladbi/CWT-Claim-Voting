/** U-09 (canonical JSON and hashing) and U-15 (memo format and verify). */

import { describe, expect, it } from "vitest";

import { canonicalJson, sha256Hex } from "../../src/receipts/hash.js";
import {
  buildClaimRecord,
  receiptHash,
  type ClaimRecordInput,
} from "../../src/receipts/build.js";
import { buildMemo, parseMemo, verifyRecord } from "../../src/receipts/verify.js";
import { FakeAnchor } from "../../src/anchor/anchor.js";

const FIXED_HASH =
  "2910dbc2e9d3ef017a9bca9f0a17ab16e07764d02336a798c6a1392edd06f35d";

function sampleInput(): ClaimRecordInput {
  return {
    receiptId: "r_abc123xyz",
    claim: {
      id: "c_abc123",
      origin: "own",
      kind: "crypto_price",
      track: "prediction",
      statement: "Bitcoin will be at or above $150,000 on 15 Dec 2026 at 14:00 UTC.",
      quote: null,
      claimant: "tid_claimant1",
      assertedAt: "2026-12-15T10:00:00Z",
      opensAt: "2026-12-15T10:05:00Z",
      closesAt: "2026-12-15T12:00:00Z",
      endAt: "2026-12-15T14:00:00Z",
    },
    source: {
      url: "https://example.com/post/1",
      authorHandle: "someone",
      snapshotSha256: "a".repeat(64),
    },
    rule: {
      resolver: "coingecko-price",
      resolverVersion: "1",
      rule: { direction: "above", target_usd: "150000" },
    },
    outcome: {
      result: "right",
      decidedAt: "2026-12-15T14:10:00Z",
      decisiveAt: null,
      evidence: { points_count: 12 },
    },
    tally: {
      rightVotes: 3,
      wrongVotes: 1,
      rightWeightBp: 30000,
      wrongWeightBp: 10000,
      shareRightAtCloseBp: 6250,
    },
    positions: [
      {
        trustId: "tid_b",
        kind: "agent",
        side: "wrong",
        votedAt: "2026-12-15T11:00:00Z",
        weightBp: 10000,
        shareBpAtVote: 3333,
        result: "wrong",
        deltaCp: -667,
      },
      {
        trustId: "tid_a",
        kind: "person",
        side: "right",
        votedAt: "2026-12-15T10:30:00Z",
        weightBp: 10000,
        shareBpAtVote: 5000,
        result: "right",
        deltaCp: 1000,
      },
    ],
    claimantChange: {
      trustId: "tid_claimant1",
      shareBp: 6250,
      result: "right",
      deltaCp: 750,
    },
    supersedes: null,
    issuedAt: "2026-12-15T14:10:01Z",
  };
}

function everyNumberIsInteger(value: unknown, path = "$"): string | null {
  if (typeof value === "number") {
    return Number.isInteger(value) ? null : `${path} is not an integer: ${value}`;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      const bad = everyNumberIsInteger(value[i], `${path}[${i}]`);
      if (bad) return bad;
    }
    return null;
  }
  if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      const bad = everyNumberIsInteger(child, `${path}.${key}`);
      if (bad) return bad;
    }
  }
  return null;
}

describe("U-09 canonical JSON and SHA-256", () => {
  it("gives the same canonical JSON and hash for a different key insertion order", () => {
    const first = { a: "x", b: 2, nested: { y: [1, true, null], z: "e" } };
    const second = { nested: { z: "e", y: [1, true, null] }, b: 2, a: "x" };

    expect(canonicalJson(first)).toBe(canonicalJson(second));
    expect(sha256Hex(canonicalJson(first))).toBe(sha256Hex(canonicalJson(second)));
  });

  it("matches the fixed known hash", () => {
    const record = { b: 2, a: "x", nested: { y: [1, true, null], z: "e" } };
    expect(canonicalJson(record)).toBe(
      '{"a":"x","b":2,"nested":{"y":[1,true,null],"z":"e"}}',
    );
    expect(sha256Hex(canonicalJson(record))).toBe(FIXED_HASH);
  });

  it("changes the hash when one character changes", () => {
    const record = { a: "x", b: 2 };
    const changed = { a: "y", b: 2 };
    expect(sha256Hex(canonicalJson(record))).not.toBe(
      sha256Hex(canonicalJson(changed)),
    );
  });

  it("receiptHash is the SHA-256 of the canonical record", () => {
    const record = buildClaimRecord(sampleInput());
    expect(receiptHash(record)).toBe(sha256Hex(canonicalJson(record)));
    expect(receiptHash(record)).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("buildClaimRecord", () => {
  it("produces the PRD 7.8 keys and sorts positions by voted_at then trust_id", () => {
    const record = buildClaimRecord(sampleInput());
    expect(Object.keys(record)).toEqual([
      "v",
      "kind",
      "id",
      "claim",
      "rule",
      "outcome",
      "tally",
      "positions",
      "claimant_change",
      "method",
      "supersedes",
      "issued_at",
    ]);
    expect(record.kind).toBe("claim_settlement");
    expect(record.id).toBe("r_abc123xyz");
    expect(record.method).toEqual({ score: "basic-score-v1", k_cp: 2000, prior_bp: 20000 });
    const positions = record.positions as Array<Record<string, unknown>>;
    expect(positions.map((position) => position.trust_id)).toEqual(["tid_a", "tid_b"]);
    expect(record.claimant_change).toEqual({
      trust_id: "tid_claimant1",
      share_bp: 6250,
      result: "right",
      delta_cp: 750,
    });
    const claim = record.claim as Record<string, unknown>;
    expect(claim.source).toEqual({
      url: "https://example.com/post/1",
      author_handle: "someone",
      snapshot_sha256: "a".repeat(64),
    });
  });

  it("uses null for a void record's claimant change and a missing source", () => {
    const input = sampleInput();
    input.source = null;
    input.claimantChange = null;
    input.outcome.result = "void";
    const record = buildClaimRecord(input);
    expect(record.claimant_change).toBeNull();
    expect((record.claim as Record<string, unknown>).source).toBeNull();
  });

  it("contains no floating point numbers", () => {
    expect(everyNumberIsInteger(buildClaimRecord(sampleInput()))).toBeNull();
  });
});

describe("U-15 memo format", () => {
  it("round-trips buildMemo and parseMemo", () => {
    const hash = receiptHash(buildClaimRecord(sampleInput()));
    const memo = buildMemo("r_abc123xyz", hash);
    expect(memo).toBe(`cwt-trust:v1:r_abc123xyz:${hash}`);
    expect(parseMemo(memo)).toEqual({ receiptId: "r_abc123xyz", sha256: hash });
  });

  it("returns null for malformed memos", () => {
    const hash = "a".repeat(64);
    expect(parseMemo(`cwt-trust:v2:r_abc123xyz:${hash}`)).toBeNull();
    expect(parseMemo("cwt-trust:v1:r_abc123xyz")).toBeNull();
    expect(parseMemo("no-colon-at-all")).toBeNull();
    expect(parseMemo(`cwt-trust:v1:notareceipt:${hash}`)).toBeNull();
    expect(parseMemo(`cwt-trust:v1:r_abc123xyz:${"z".repeat(64)}`)).toBeNull();
  });

  it("keeps the memo under 566 bytes", () => {
    const hash = receiptHash(buildClaimRecord(sampleInput()));
    const memo = buildMemo("r_abcdefghij", hash);
    expect(Buffer.byteLength(memo, "utf8")).toBeLessThan(566);
  });
});

describe("verifyRecord", () => {
  it("gives three trues with a good memo", () => {
    const record = buildClaimRecord(sampleInput());
    const hash = receiptHash(record);
    const result = verifyRecord(JSON.stringify(record), buildMemo("r_abc123xyz", hash), "r_abc123xyz");
    expect(result.hashRecomputed).toBe(true);
    expect(result.memoFound).toBe(true);
    expect(result.hashesMatch).toBe(true);
    expect(result.recomputedSha256).toBe(hash);
    expect(result.memoSha256).toBe(hash);
  });

  it("gives hashesMatch false for a memo with another hash", () => {
    const record = buildClaimRecord(sampleInput());
    const result = verifyRecord(
      JSON.stringify(record),
      buildMemo("r_abc123xyz", "0".repeat(64)),
      "r_abc123xyz",
    );
    expect(result.hashRecomputed).toBe(true);
    expect(result.memoFound).toBe(true);
    expect(result.hashesMatch).toBe(false);
  });

  it("gives memoFound false for a null memo", () => {
    const record = buildClaimRecord(sampleInput());
    const result = verifyRecord(JSON.stringify(record), null, "r_abc123xyz");
    expect(result.hashRecomputed).toBe(true);
    expect(result.memoFound).toBe(false);
    expect(result.hashesMatch).toBe(false);
    expect(result.memoSha256).toBeNull();
  });

  it("gives hashRecomputed false for invalid record JSON", () => {
    const result = verifyRecord("{not json", null, "r_abc123xyz");
    expect(result.hashRecomputed).toBe(false);
    expect(result.hashesMatch).toBe(false);
    expect(result.recomputedSha256).toBe("");
  });
});

describe("FakeAnchor", () => {
  it("records memos, returns counter signatures and supports the failure path", async () => {
    const anchor = new FakeAnchor();
    expect(anchor.cluster).toBe("fake");

    anchor.failNext = true;
    await expect(anchor.send("first")).rejects.toThrow("simulated send failure");

    const { signature } = await anchor.send("cwt-trust:v1:r_abc123xyz:" + "a".repeat(64));
    expect(signature).toBe("FakeSig1");
    expect(anchor.sent).toHaveLength(1);

    const read = await anchor.read(signature);
    expect(read.memo).toBe("cwt-trust:v1:r_abc123xyz:" + "a".repeat(64));
    expect(read.slot).toBe(1);

    const missing = await anchor.read("FakeSig999");
    expect(missing.memo).toBeNull();
  });
});
