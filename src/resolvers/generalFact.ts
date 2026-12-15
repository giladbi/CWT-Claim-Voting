/**
 * `evidence-quote`, version 1.
 *
 * A general fact is settled by reading one or more public web pages and asking
 * whether exact strings are still there. The resolver never guesses: when a
 * page cannot be read it voids the claim instead of deciding on missing
 * evidence, and when a string is missing it says so in the evidence object.
 *
 * The fetch function can be injected so tests never touch the network.
 */

import { createHash } from "node:crypto";
import * as cheerio from "cheerio";
import { z } from "zod";

import type { ClaimForResolve, Resolution, Resolver } from "../core/types.js";
import type { ClaimKind } from "../core/types.js";
import { iso } from "../core/clock.js";

const FETCH_TIMEOUT_MS = 15_000;
const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";

const isoString = z
  .string()
  .refine((value) => !Number.isNaN(Date.parse(value)), "deadline must be an ISO 8601 time");

const evidenceSchema = z.object({
  url: z
    .string()
    .refine((value) => {
      try {
        return new URL(value).protocol === "https:";
      } catch {
        return false;
      }
    }, "evidence url must be a valid https url"),
  must_contain: z
    .array(
      z
        .string()
        .min(2)
        .max(200)
        .refine((value) => value.trim().length >= 2, "must_contain strings cannot be blank"),
    )
    .min(1)
    .max(10),
});

const generalFactRuleSchema = z.object({
  statement: z.string().min(1).max(500),
  evidence: z.array(evidenceSchema).min(1).max(5),
  deadline: isoString,
});

type ParsedGeneralFactRule = z.infer<typeof generalFactRuleSchema>;

export interface EvidenceQuoteResolverOptions {
  fetchImpl?: typeof fetch;
}

interface EvidenceItem {
  url: string;
  status: number;
  bytes: number;
  text_sha256: string;
  missing: string[];
}

/** Collapses runs of whitespace so a string matches across HTML line breaks. */
function normalizeWhitespace(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

/** Strips tags and scripts, then collapses whitespace. Case is kept. */
export function htmlToText(html: string): string {
  const $ = cheerio.load(html);
  $("script, style, noscript").remove();
  return normalizeWhitespace($.root().text());
}

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

/** Plain English list of the required strings, each in double quotes. */
function quotedStrings(strings: string[]): string {
  return strings.map((value) => `"${value}"`).join(" and ");
}

function parseRule(rule: unknown): ParsedGeneralFactRule {
  return generalFactRuleSchema.parse(rule);
}

export function createEvidenceQuoteResolver(options: EvidenceQuoteResolverOptions = {}): Resolver {
  const fetchImpl = options.fetchImpl ?? fetch;
  const kinds: ClaimKind[] = ["general_fact"];

  /** Reads one page. Throws a plain Error naming the url on any failure. */
  async function readPage(url: string): Promise<{ item: EvidenceItem; text: string }> {
    let response: Response;
    try {
      response = await fetchImpl(url, {
        redirect: "follow",
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
        headers: { "user-agent": USER_AGENT, accept: "text/html,application/xhtml+xml,*/*" },
      });
    } catch (error) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new Error(`could not read ${url}: ${detail}`);
    }

    if (!response.ok) {
      throw new Error(`could not read ${url}: HTTP ${response.status}`);
    }

    const buffer = await response.arrayBuffer();
    const html = new TextDecoder("utf-8").decode(buffer);
    const text = htmlToText(html);
    return {
      item: {
        url,
        status: response.status,
        bytes: buffer.byteLength,
        text_sha256: sha256(text),
        missing: [],
      },
      text,
    };
  }

  return {
    id: "evidence-quote",
    version: "v1",
    kinds,

    validateRule(rule: unknown): ParsedGeneralFactRule {
      return parseRule(rule);
    },

    describe(rule: unknown): string {
      const parsed = parseRule(rule);
      const clauses = parsed.evidence.map(
        (item) => `${item.url} still contains ${quotedStrings(item.must_contain)}`,
      );
      return `This claim is right only if ${clauses.join(" and ")} when the deadline passes.`;
    },

    async resolve(claim: ClaimForResolve, now: Date): Promise<Resolution> {
      const rule = parseRule(claim.rule);
      const nowMs = now.getTime();
      const deadlineMs = Date.parse(rule.deadline);

      // Before the deadline nothing has been decided yet.
      if (nowMs < deadlineMs) return { status: "pending" };

      const decidedAt = iso(now);
      const stringsRequired = [...new Set(rule.evidence.flatMap((item) => item.must_contain))];

      const items: EvidenceItem[] = [];
      for (const evidence of rule.evidence) {
        let page: { item: EvidenceItem; text: string };
        try {
          page = await readPage(evidence.url);
        } catch (error) {
          // Never decide on missing evidence: void and name the url.
          const reason = error instanceof Error ? error.message : String(error);
          return {
            status: "final",
            outcome: "void",
            decidedAt,
            decisiveAt: iso(new Date(deadlineMs)),
            evidence: { checked_at: decidedAt, items, strings_required: stringsRequired },
            reason,
          };
        }

        const text = normalizeWhitespace(page.text);
        page.item.missing = evidence.must_contain.filter(
          (value) => !text.includes(normalizeWhitespace(value)),
        );
        items.push(page.item);
      }

      const outcome = items.every((item) => item.missing.length === 0) ? "right" : "wrong";

      return {
        status: "final",
        outcome,
        decidedAt,
        decisiveAt: iso(new Date(deadlineMs)),
        evidence: { checked_at: decidedAt, items, strings_required: stringsRequired },
      };
    },
  };
}
