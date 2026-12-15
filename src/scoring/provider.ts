/**
 * Score provider plug-in backed by basic-score-v1 (PRD 5, plug-in 4).
 * No database code here: the caller supplies a loader for a Trust ID's events.
 */

import type {
  ScoreEvent,
  ScoreProvider,
  ScoreView,
  SettlementInput,
} from "../core/types.js";
import { METHOD, buildSettlementEvents, scoreView, voteWeightBp } from "./basicScore.js";

export function createBasicScoreProvider(
  loadEvents: (trustId: string) => ScoreEvent[] | Promise<ScoreEvent[]>,
): ScoreProvider {
  return {
    id: METHOD,

    onSettlement(input: SettlementInput): ScoreEvent[] {
      return buildSettlementEvents(input);
    },

    async getScore(trustId: string): Promise<ScoreView> {
      return scoreView(trustId, await loadEvents(trustId));
    },

    async getVoteWeightBp(trustId: string): Promise<number> {
      const view = scoreView(trustId, await loadEvents(trustId));
      return voteWeightBp(view.displayCp, view.n);
    },
  };
}
