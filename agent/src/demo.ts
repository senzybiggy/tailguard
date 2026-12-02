import type { PricePoint } from "./types.js";
import { DEFAULT_RULES } from "./rules.js";
import { DecisionEngine } from "./engine.js";
import { anchorDecision } from "./anchor.js";

/**
 * Scripted end-to-end proof of the gate-critical loop:
 *   market prices → rule decisions → plain-English log → Solana devnet anchors.
 *
 * The price feed is a SCRIPTED scenario built on the labelled demo sample
 * (clearly marked DEMO — it replays a plausible SOL dip, a JUP jump and a
 * BONK volatility spike so every rule path fires: no-trigger, auto-acted,
 * and awaiting-approval). Anchoring is REAL: hashes go to Solana devnet.
 */

const T0 = Date.now();
const MIN = 60_000;

function pt(
  assetId: string,
  symbol: string,
  priceUsd: number,
  minutesAgo: number,
): PricePoint {
  return {
    assetId,
    symbol,
    priceUsd,
    timestamp: T0 - minutesAgo * MIN,
    source: "demo-sample",
  };
}

// A 60-minute scenario, oldest first.
const FEED: PricePoint[] = [
  pt("solana", "SOL", 184.32, 60),
  pt("jupiter-exchange-solana", "JUP", 0.5124, 60),
  pt("bonk", "BONK", 0.0000312, 30),
  pt("solana", "SOL", 183.1, 45),
  pt("bonk", "BONK", 0.0000339, 15), // BONK swings +8.65% range in 30m -> alert fires
  pt("solana", "SOL", 178.4, 15),
  pt("jupiter-exchange-solana", "JUP", 0.489, 15),
  pt("solana", "SOL", 175.2, 0), // SOL -4.95% in 60m -> fires, $25 <= $50 -> auto
  pt("jupiter-exchange-solana", "JUP", 0.5415, 0), // JUP +5.68% -> fires, $75 > $50 -> approval
];

async function main() {
  console.log("=".repeat(72));
  console.log("TailGuard DEMO — scripted prices (DEMO sample data, labelled)");
  console.log("Loop: prices -> rule decisions -> plain-English log -> devnet anchor");
  console.log("=".repeat(72));

  const engine = new DecisionEngine(DEFAULT_RULES);
  const records = FEED.flatMap((p) => engine.ingest(p));

  for (const record of records) {
    console.log(
      `\n[${record.id}] ${record.symbol} rule=${record.ruleId} ` +
        `status=${record.status}`,
    );
    console.log(`  ${record.explanation}`);
    // Per-decision isolation: anchorDecision is designed never to throw, and
    // this try/catch is belt-and-braces — one bad anchor must never abort
    // the remaining decisions or the final summary.
    try {
      const result = await anchorDecision(record);
      if (result.status === "anchored") {
        console.log(`  ⛓  anchored on Solana devnet: ${result.txSignature}`);
        console.log(`     ${result.explorerUrl}`);
      } else if (result.status === "unconfirmed") {
        console.log(
          `  ⚠  anchor UNCONFIRMED: tx ${result.txSignature} was sent but ` +
            `not confirmed — ${result.reason}`,
        );
        console.log(`     ${result.explorerUrl}`);
      } else {
        console.log(`  ⚠  anchor BLOCKED: ${result.reason}`);
      }
    } catch (err) {
      record.anchorStatus = "blocked";
      console.log(
        `  ⚠  anchor BLOCKED: unexpected error: ${(err as Error).message}`,
      );
    }
  }

  const anchored = records.filter((r) => r.anchorStatus === "anchored");
  console.log("\n" + "=".repeat(72));
  console.log(
    `Decisions: ${records.length} | triggered: ${records.filter((r) => r.triggered).length} ` +
      `| anchored: ${anchored.length}/${records.length}`,
  );
  console.log(
    anchored.length === records.length
      ? "LOOP PROOF: COMPLETE — every decision is hashed and anchored on devnet."
      : "LOOP PROOF: PARTIAL — decisions + hashes work; anchoring incomplete (see above).",
  );
}

main().catch((err) => {
  console.error("Demo failed:", err);
  process.exit(1);
});
