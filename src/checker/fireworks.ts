/** Fireworks checker: one call to /chat/completions with the check-v1 schema. */

import { z } from "zod";
import type { CheckCandidate, CheckInput, CheckOutput, Checker } from "../core/types.js";
import { CheckerError } from "./checker.js";
import { PROMPT_VERSION, SYSTEM_PROMPT, checkSchema } from "./prompts/check-v1.js";

export type FetchLike = (
  url: string,
  init: {
    method: string;
    headers: Record<string, string>;
    body: string;
  },
) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface FireworksCheckerOptions {
  apiKey: string;
  baseUrl: string;
  model: string;
  fetchImpl?: FetchLike;
  /** Injected millisecond clock, used only to measure elapsed ms. */
  now?: () => number;
}

const claimSchema = z
  .object({
    checkable: z.boolean(),
    kind: z.enum(["crypto_price", "general_fact", "other"]),
    statement: z.string(),
    quote: z.string().nullable(),
    asset_query: z.string().nullable(),
    direction: z.enum(["above", "below"]).nullable(),
    comparator: z.enum(["at_time", "touch_by"]).nullable(),
    target_usd: z.string().nullable(),
    end_at: z.string().nullable(),
    missing: z.array(z.enum(["asset", "number", "date", "direction"])),
    flags: z.array(
      z.enum(["spam", "abuse", "private_person", "opinion", "joke_or_quoting_other"]),
    ),
    confidence: z.number().int().min(0).max(100),
    note: z.string(),
  })
  .strict();

const outputSchema = z
  .object({
    claims: z.array(claimSchema).max(5),
  })
  .strict();

const envelopeSchema = z
  .object({
    choices: z
      .array(
        z
          .object({
            message: z.object({ content: z.string() }),
          })
          .passthrough(),
      )
      .min(1),
  })
  .passthrough();

type ModelClaim = z.infer<typeof claimSchema>;

function toCandidate(claim: ModelClaim, index: number): CheckCandidate {
  return {
    index,
    checkable: claim.checkable,
    kind: claim.kind,
    statement: claim.statement,
    quote: claim.quote,
    assetQuery: claim.asset_query,
    direction: claim.direction,
    comparator: claim.comparator,
    targetUsd: claim.target_usd,
    endAt: claim.end_at,
    missing: claim.missing,
    flags: claim.flags,
    confidence: claim.confidence,
    note: claim.note,
  };
}

function isRetryable(err: unknown): boolean {
  return err instanceof z.ZodError || err instanceof SyntaxError;
}

export function createFireworksChecker(options: FireworksCheckerOptions): Checker {
  const fetchImpl: FetchLike = options.fetchImpl ?? (fetch as unknown as FetchLike);
  const now = options.now ?? (() => Date.now());
  const url = `${options.baseUrl.replace(/\/+$/, "")}/chat/completions`;

  async function call(input: CheckInput, responseFormat: unknown): Promise<ModelClaim[]> {
    const response = await fetchImpl(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${options.apiKey}`,
      },
      body: JSON.stringify({
        model: options.model,
        temperature: 0,
        response_format: responseFormat,
        messages: [
          { role: "system", content: SYSTEM_PROMPT },
          {
            role: "user",
            content: JSON.stringify({
              mode: input.mode,
              now: input.now,
              text: `<source>${input.text}</source>`,
            }),
          },
        ],
      }),
    });

    if (!response.ok) throw new CheckerError("check not available");

    const payload = await response.json();
    const envelope = envelopeSchema.parse(payload);
    const first = envelope.choices[0];
    if (!first) throw new CheckerError("check not available");

    const parsed: unknown = JSON.parse(first.message.content);
    return outputSchema.parse(parsed).claims;
  }

  return {
    id: "fireworks",
    async check(input: CheckInput): Promise<CheckOutput> {
      const started = now();
      let claims: ModelClaim[];
      try {
        claims = await call(input, {
          type: "json_schema",
          json_schema: { name: "check_v1", schema: checkSchema },
        });
      } catch (err) {
        if (!isRetryable(err)) throw new CheckerError("check not available");
        try {
          claims = await call(input, { type: "json_object" });
        } catch {
          throw new CheckerError("check not available");
        }
      }
      const ms = Math.max(0, now() - started);
      return {
        candidates: claims.map(toCandidate),
        model: options.model,
        promptVersion: PROMPT_VERSION,
        ms,
      };
    },
  };
}
