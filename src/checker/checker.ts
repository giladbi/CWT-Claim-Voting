/** Checker plug-in surface (PRD section 5). */

export type { Checker, CheckInput, CheckOutput, CheckCandidate } from "../core/types.js";

/** Raised when the model answer cannot be used, for example after one retry. */
export class CheckerError extends Error {
  constructor(message = "check not available") {
    super(message);
    this.name = "CheckerError";
  }
}
