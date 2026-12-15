/** Solana Memo anchor built on @solana/kit and @solana-program/memo (v4 Memo). */

import { readFile } from "node:fs/promises";
import {
  appendTransactionMessageInstruction,
  createKeyPairSignerFromBytes,
  createSolanaRpc,
  createTransactionMessage,
  getSignatureFromTransaction,
  sendTransactionWithoutConfirmingFactory,
  setTransactionMessageFeePayerSigner,
  setTransactionMessageLifetimeUsingBlockhash,
  signTransactionMessageWithSigners,
  type ClusterUrl,
  type KeyPairSigner,
  type Signature,
} from "@solana/kit";
import {
  getAddMemoInstruction,
  SUPPORTED_MEMO_PROGRAM_ADDRESSES,
} from "@solana-program/memo";

import type { Anchor } from "../core/types.js";

export interface SolanaMemoAnchorOptions {
  rpcUrl: string;
  cluster: string;
  keypairPath?: string;
  keypairJson?: string;
}

interface ParsedInstructionLike {
  programId?: unknown;
  parsed?: unknown;
  data?: unknown;
}

const MEMO_LOG_RE = /^Program log: Memo(?: \(len \d+\))?: ?(.*)$/;

/** Decodes a keypair from the Solana CLI JSON (64-byte array) or `{ secretKey }`. */
async function loadSigner(options: SolanaMemoAnchorOptions): Promise<KeyPairSigner> {
  let raw = options.keypairJson;
  if (!raw) {
    const path =
      options.keypairPath ??
      process.env.SOLANA_KEYPAIR_PATH ??
      process.env.SOLANA_KEYPAIR_JSON;
    if (!path) {
      throw new Error(
        "Solana anchor: no keypair configured (SOLANA_KEYPAIR_PATH or SOLANA_KEYPAIR_JSON)",
      );
    }
    raw = path.trim().startsWith("[") || path.trim().startsWith("{")
      ? path
      : await readFile(path, "utf8");
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    throw new Error("Solana anchor: keypair is not valid JSON");
  }
  const bytes = Array.isArray(parsed)
    ? parsed
    : (parsed as { secretKey?: unknown } | null)?.secretKey;
  if (!Array.isArray(bytes) || bytes.length !== 64) {
    throw new Error("Solana anchor: keypair must be a 64-byte JSON array");
  }
  return createKeyPairSignerFromBytes(new Uint8Array(bytes as number[]));
}

function memoFromInstruction(instruction: ParsedInstructionLike): string | null {
  const programId = instruction.programId;
  if (
    typeof programId !== "string" ||
    !(SUPPORTED_MEMO_PROGRAM_ADDRESSES as readonly string[]).includes(programId)
  ) {
    return null;
  }
  const parsed = instruction.parsed;
  if (typeof parsed === "string") return parsed;
  if (parsed && typeof parsed === "object") {
    const info = (parsed as { info?: unknown }).info;
    if (typeof info === "string") return info;
    if (info && typeof info === "object") {
      const memo = (info as { memo?: unknown }).memo;
      if (typeof memo === "string") return memo;
    }
  }
  if (typeof instruction.data === "string") {
    try {
      return Buffer.from(instruction.data, "base64").toString("utf8");
    } catch {
      return null;
    }
  }
  return null;
}

/** Creates an Anchor that writes each record hash as a Solana Memo transaction. */
export function createSolanaMemoAnchor(options: SolanaMemoAnchorOptions): Anchor {
  const rpc = createSolanaRpc(options.rpcUrl as ClusterUrl);

  return {
    id: "solana-memo",
    cluster: options.cluster,

    async send(memo: string): Promise<{ signature: string }> {
      const signer = await loadSigner(options);
      const { value: latestBlockhash } = await rpc.getLatestBlockhash().send();
      const message = appendTransactionMessageInstruction(
        getAddMemoInstruction({ memo }),
        setTransactionMessageLifetimeUsingBlockhash(
          latestBlockhash,
          setTransactionMessageFeePayerSigner(
            signer,
            createTransactionMessage({ version: 0 }),
          ),
        ),
      );
      const signed = await signTransactionMessageWithSigners(message);
      await sendTransactionWithoutConfirmingFactory({ rpc })(signed, {
        commitment: "confirmed",
      });
      return { signature: getSignatureFromTransaction(signed) as string };
    },

    async read(
      signature: string,
    ): Promise<{ memo: string | null; slot: number; blockTime: number | null }> {
      const response = await rpc
        .getTransaction(signature as Signature, {
          encoding: "jsonParsed",
          maxSupportedTransactionVersion: 0,
        })
        .send();
      if (!response) return { memo: null, slot: 0, blockTime: null };

      const instructions =
        (response.transaction.message.instructions ?? []) as readonly ParsedInstructionLike[];
      for (const instruction of instructions) {
        const memo = memoFromInstruction(instruction);
        if (memo !== null) {
          return {
            memo,
            slot: Number(response.slot),
            blockTime: response.blockTime === null ? null : Number(response.blockTime),
          };
        }
      }

      for (const line of response.meta?.logMessages ?? []) {
        const match = MEMO_LOG_RE.exec(line);
        if (match) {
          return {
            memo: match[1] ?? "",
            slot: Number(response.slot),
            blockTime: response.blockTime === null ? null : Number(response.blockTime),
          };
        }
      }

      return {
        memo: null,
        slot: Number(response.slot),
        blockTime: response.blockTime === null ? null : Number(response.blockTime),
      };
    },
  };
}
