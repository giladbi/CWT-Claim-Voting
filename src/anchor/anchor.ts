/** Anchor interface re-export and the in-memory fake anchor for tests. */

import type { Anchor } from "../core/types.js";

export type { Anchor } from "../core/types.js";

export interface RecordedAnchor {
  memo: string;
  slot: number;
  blockTime: number | null;
}

/**
 * In-memory anchor: `send` records the memo and returns "FakeSig" plus a
 * counter; `read` returns what was recorded. Set `failNext` to make the next
 * send reject once.
 */
export class FakeAnchor implements Anchor {
  readonly id = "fake";
  readonly cluster = "fake";

  failNext = false;
  readonly sent: string[] = [];
  private readonly bySignature = new Map<string, RecordedAnchor>();
  private counter = 0;

  async send(memo: string): Promise<{ signature: string }> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error("FakeAnchor: simulated send failure");
    }
    this.counter += 1;
    const signature = `FakeSig${this.counter}`;
    this.sent.push(memo);
    this.bySignature.set(signature, {
      memo,
      slot: this.counter,
      blockTime: 1_700_000_000 + this.counter,
    });
    return { signature };
  }

  async read(
    signature: string,
  ): Promise<{ memo: string | null; slot: number; blockTime: number | null }> {
    const recorded = this.bySignature.get(signature);
    if (!recorded) return { memo: null, slot: 0, blockTime: null };
    return { memo: recorded.memo, slot: recorded.slot, blockTime: recorded.blockTime };
  }
}
