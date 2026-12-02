import { CoinGeckoClient } from "./coingecko.js";
import { DEFAULT_RULES, DEFAULT_WATCHLIST } from "./rules.js";
import { DecisionEngine } from "./engine.js";
import { anchorDecision } from "./anchor.js";

/**
 * TailGuard agent worker — live polling mode.
 *
 * Polls CoinGecko for the watchlist, evaluates rules, prints the decision log
 * and anchors every decision on Solana devnet. Paper actions only.
 *
 * Without COINGECKO_API_KEY it runs on clearly-labelled DEMO sample data so
 * the loop is testable before the Analyst key is claimed (Dec 3). With the
 * key in the environment it uses live data — no code changes.
 */

const POLL_MS = Number(process.env.TAILGUARD_POLL_MS ?? 60_000);

async function tick(
  client: CoinGeckoClient,
  engine: DecisionEngine,
): Promise<void> {
  const prices = await client.getPrices(DEFAULT_WATCHLIST);
  for (const point of prices) {
    for (const record of engine.ingest(point)) {
      console.log(
        `[${new Date(record.timestamp).toISOString()}] ${record.symbol} ` +
          `${record.status} — ${record.explanation}`,
      );
      const result = await anchorDecision(record);
      console.log(
        result.status === "anchored"
          ? `  ⛓  ${result.explorerUrl}`
          : `  ⚠  anchor blocked: ${result.reason}`,
      );
    }
  }
}

async function main() {
  const client = new CoinGeckoClient();
  console.log(
    `TailGuard worker starting — CoinGecko mode: ${client.mode}` +
      (client.mode === "demo"
        ? " (DEMO sample data, labelled; set COINGECKO_API_KEY for live)"
        : " (live)"),
  );
  console.log("Data by CoinGecko API.");
  const engine = new DecisionEngine(DEFAULT_RULES);
  await tick(client, engine);
  setInterval(() => {
    tick(client, engine).catch((e) =>
      console.error("tick failed:", (e as Error).message),
    );
  }, POLL_MS);
}

main().catch((err) => {
  console.error("Worker failed:", err);
  process.exit(1);
});
