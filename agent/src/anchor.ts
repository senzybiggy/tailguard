import {
  Connection,
  Keypair,
  PublicKey,
  Transaction,
  TransactionInstruction,
} from "@solana/web3.js";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { DecisionRecord, ResolutionRecord } from "./types.js";
import { hashRecord } from "./engine.js";

/**
 * Solana devnet anchoring.
 *
 * Each decision record is hashed (sha256) and the hash is written to Solana
 * DEVNET in a Memo-program transaction: memo text is `TG1:<decisionId>:<hash>`.
 * That makes the decision log tamper-evident — anyone can recompute the hash
 * of a record and check it against the on-chain memo on Solana Explorer.
 *
 * Devnet only. The signer keypair is generated locally and stored under
 * ~/workspace/tailguard/.keys/ (gitignored). It holds no real funds, ever.
 */

export const MEMO_PROGRAM_ID = new PublicKey(
  "MemoSq4gqABAXKb96qnH8TysNcWxMyWCqXgDLGmfcHr",
);
export const DEVNET_RPC =
  process.env.SOLANA_DEVNET_RPC ?? "https://api.devnet.solana.com";

export function keysDir(): string {
  const here = dirname(fileURLToPath(import.meta.url));
  return join(here, "..", "..", ".keys");
}

export function keypairPath(): string {
  return join(keysDir(), "devnet.json");
}

/** Load the local devnet keypair, generating and saving one if none exists. */
export function loadOrCreateKeypair(): Keypair {
  const path = keypairPath();
  if (existsSync(path)) {
    const secret = Uint8Array.from(JSON.parse(readFileSync(path, "utf8")));
    return Keypair.fromSecretKey(secret);
  }
  const kp = Keypair.generate();
  mkdirSync(keysDir(), { recursive: true });
  writeFileSync(path, JSON.stringify(Array.from(kp.secretKey)), {
    mode: 0o600,
  });
  return kp;
}

export interface AnchorResult {
  status: "anchored" | "blocked" | "unconfirmed";
  txSignature?: string;
  explorerUrl?: string;
  reason?: string;
  signer: string;
  balanceSol: number;
}

const CONFIRM_TIMEOUT_MS = 120_000;
const CONFIRM_POLL_MS = 2_000;

/**
 * Confirm a transaction by HTTP polling ONLY.
 *
 * The previous implementation used sendAndConfirmTransaction, which depends
 * on a WebSocket subscription to observe confirmation. The wss endpoint is
 * unreliable in this environment (TLS EPROTO failures), so transactions that
 * had actually landed and finalized were reported as expired
 * (TransactionExpiredBlockheightExceededError). getSignatureStatuses is a
 * plain HTTP RPC call, so polling it never touches a WebSocket.
 *
 * Resolves with the observed status once the transaction is confirmed or
 * finalized; throws if it failed on-chain, if its blockhash expired before
 * it was ever seen, or on timeout.
 */
export async function pollForConfirmation(
  connection: Connection,
  signature: string,
  opts: {
    timeoutMs?: number;
    pollMs?: number;
    lastValidBlockHeight?: number;
  } = {},
): Promise<"confirmed" | "finalized"> {
  const timeoutMs = opts.timeoutMs ?? CONFIRM_TIMEOUT_MS;
  const pollMs = opts.pollMs ?? CONFIRM_POLL_MS;
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const { value } = await connection.getSignatureStatuses([signature]);
    const status = value[0];
    if (status) {
      if (status.err) {
        throw new Error(
          `transaction failed on-chain: ${JSON.stringify(status.err)}`,
        );
      }
      if (
        status.confirmationStatus === "confirmed" ||
        status.confirmationStatus === "finalized"
      ) {
        return status.confirmationStatus;
      }
    } else if (opts.lastValidBlockHeight !== undefined) {
      const height = await connection.getBlockHeight("confirmed");
      if (height > opts.lastValidBlockHeight) {
        throw new Error(
          "blockhash expired before the transaction was seen on-chain",
        );
      }
    }
    if (Date.now() >= deadline) {
      throw new Error(
        `transaction was not confirmed within ${timeoutMs}ms (HTTP polling)`,
      );
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

let fundingFailedThisProcess = false;

/** Try to fund the signer from the devnet faucet. Returns the new balance. */
export async function tryFund(
  connection: Connection,
  signer: Keypair,
  attempts = 3,
): Promise<number> {
  let balance = await connection.getBalance(signer.publicKey);
  if (fundingFailedThisProcess) return balance;
  for (let i = 0; i < attempts && balance < 0.05 * 1e9; i++) {
    try {
      const sig = await connection.requestAirdrop(
        signer.publicKey,
        1 * 1e9, // 1 devnet SOL
      );
      await pollForConfirmation(connection, sig, { timeoutMs: 60_000 });
    } catch {
      // Faucet is rate-limited; wait and retry.
      await new Promise((r) => setTimeout(r, 4000));
    }
    balance = await connection.getBalance(signer.publicKey);
  }
  if (balance < 0.05 * 1e9) fundingFailedThisProcess = true;
  return balance;
}

/**
 * Anchor one record on devnet — a decision record or a human resolution
 * record; both carry an id plus hash/anchor fields and use the same memo
 * scheme (`TG1:<recordId>:<hash>`).
 *
 * NEVER throws. Every failure is per-record: the record's anchorStatus is
 * set and an AnchorResult is returned, so one bad anchor can never abort the
 * caller's remaining decisions.
 *  - "blocked":     nothing reached the chain (funding, send failure, RPC
 *                   error) — the reason says exactly what happened.
 *  - "unconfirmed": the transaction was sent (record.anchorTx holds its
 *                   signature) but HTTP confirmation polling failed or timed
 *                   out; it may still land and can be checked later.
 */
export async function anchorDecision(
  record: DecisionRecord | ResolutionRecord,
  opts: { connection?: Connection; signer?: Keypair; fund?: boolean } = {},
): Promise<AnchorResult> {
  const connection =
    opts.connection ?? new Connection(DEVNET_RPC, "confirmed");
  const signer = opts.signer ?? loadOrCreateKeypair();
  const signerAddr = signer.publicKey.toBase58();
  let balanceSol = 0;
  const blocked = (reason: string): AnchorResult => {
    record.anchorStatus = "blocked";
    return { status: "blocked", signer: signerAddr, balanceSol, reason };
  };
  try {
    let balance = await connection.getBalance(signer.publicKey);
    if (balance < 0.01 * 1e9 && opts.fund !== false) {
      balance = await tryFund(connection, signer);
    }
    balanceSol = balance / 1e9;
    if (balance < 0.001 * 1e9) {
      return blocked(
        `Devnet signer ${signerAddr} has ${balanceSol} SOL. NOTE: the RPC ` +
          `faucet is closed on devnet (HTTP 410), so \`solana airdrop\` will ` +
          `not work. Fund it via the web faucet instead: open ` +
          `https://faucet.solana.com, select Devnet, paste ${signerAddr}, ` +
          `request SOL, then re-run.`,
      );
    }
    const hash = hashRecord(record);
    record.hash = hash;
    const memo = `TG1:${record.id}:${hash}`;
    const { blockhash, lastValidBlockHeight } =
      await connection.getLatestBlockhash("confirmed");
    const tx = new Transaction().add(
      new TransactionInstruction({
        programId: MEMO_PROGRAM_ID,
        keys: [{ pubkey: signer.publicKey, isSigner: true, isWritable: true }],
        data: Buffer.from(memo, "utf8"),
      }),
    );
    tx.feePayer = signer.publicKey;
    tx.recentBlockhash = blockhash;
    tx.lastValidBlockHeight = lastValidBlockHeight;
    tx.sign(signer);
    let signature: string;
    try {
      signature = await connection.sendRawTransaction(tx.serialize(), {
        preflightCommitment: "confirmed",
      });
    } catch (err) {
      return blocked(`anchor send failed: ${(err as Error).message}`);
    }
    record.anchorTx = signature;
    try {
      await pollForConfirmation(connection, signature, {
        lastValidBlockHeight,
      });
    } catch (err) {
      record.anchorStatus = "unconfirmed";
      return {
        status: "unconfirmed",
        txSignature: signature,
        explorerUrl: `https://explorer.solana.com/tx/${signature}?cluster=devnet`,
        signer: signerAddr,
        balanceSol,
        reason: `transaction sent but not confirmed: ${(err as Error).message}`,
      };
    }
    record.anchorStatus = "anchored";
    return {
      status: "anchored",
      txSignature: signature,
      explorerUrl: `https://explorer.solana.com/tx/${signature}?cluster=devnet`,
      signer: signerAddr,
      balanceSol,
    };
  } catch (err) {
    return blocked(`anchor failed: ${(err as Error).message}`);
  }
}
