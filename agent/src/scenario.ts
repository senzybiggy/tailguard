import type {
  DashboardState,
  DecisionRecord,
  PricePoint,
  WatchlistEntry,
} from "./types.js";
import { DEFAULT_RULES, DEFAULT_WATCHLIST } from "./rules.js";
import { DecisionEngine } from "./engine.js";
import { anchorDecision } from "./anchor.js";

/**
 * The scripted demo scenario, shared by the dashboard export
 * (export-dashboard.ts) and the API server (server.ts) so both seed from
 * exactly the same pipeline: labelled DEMO sample prices → decision engine
 * → real Solana devnet anchors.
 *
 * The scenario replays a plausible SOL dip, a JUP jump and a BONK
 * volatility spike so every rule path fires: no-trigger, auto-acted, and
 * awaiting-approval (dec-9, the JUP decision the owner can approve/reject).
 */

const MIN = 60_000;

function pt(
  t0: number,
  assetId: string,
  symbol: string,
  priceUsd: number,
  minutesAgo: number,
): PricePoint {
  return {
    assetId,
    symbol,
    priceUsd,
    timestamp: t0 - minutesAgo * MIN,
    source: "demo-sample",
  };
}

/** The scenario feed, relative to a base time. Identical to demo.ts. */
export function scenarioFeed(t0: number): PricePoint[] {
  return [
    pt(t0, "solana", "SOL", 184.32, 60),
    pt(t0, "jupiter-exchange-solana", "JUP", 0.5124, 60),
    pt(t0, "bonk", "BONK", 0.0000312, 30),
    pt(t0, "solana", "SOL", 183.1, 45),
    pt(t0, "bonk", "BONK", 0.0000339, 15),
    pt(t0, "solana", "SOL", 178.4, 15),
    pt(t0, "jupiter-exchange-solana", "JUP", 0.489, 15),
    pt(t0, "solana", "SOL", 175.2, 0),
    pt(t0, "jupiter-exchange-solana", "JUP", 0.5415, 0),
  ];
}

const ASSET_NAMES: Record<string, string> = {
  solana: "Solana",
  "jupiter-exchange-solana": "Jupiter",
  bonk: "Bonk",
};

function fmtPrice(n: number): string {
  return n >= 1 ? n.toFixed(2) : n.toFixed(6);
}
function fmtPct(n: number): string {
  return `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;
}

/** Latest price + headline stat per watchlist asset, derived from the run. */
export function buildWatchlist(
  feed: PricePoint[],
  records: DecisionRecord[],
): WatchlistEntry[] {
  return DEFAULT_WATCHLIST.map(({ assetId, symbol }) => {
    const points = feed.filter((p) => p.assetId === assetId);
    const latest = points[points.length - 1];
    const assetRecords = records.filter((r) => r.assetId === assetId);
    const last = assetRecords[assetRecords.length - 1];
    const rule = DEFAULT_RULES.find((r) => r.id === last?.ruleId);
    let statText = "";
    if (last && rule) {
      statText =
        rule.type === "price_move_pct" && last.dataSeen.movePct !== null
          ? `${fmtPct(last.dataSeen.movePct)} in ${rule.windowMinutes} min`
          : rule.type === "volatility_spike" && last.dataSeen.rangePct !== null
            ? `${last.dataSeen.rangePct.toFixed(2)}% range in ${rule.windowMinutes} min`
            : "";
    }
    return {
      assetId,
      symbol,
      name: ASSET_NAMES[assetId] ?? symbol,
      priceUsd: latest.priceUsd,
      priceText: `$${fmtPrice(latest.priceUsd)}`,
      observedAt: latest.timestamp,
      source: latest.source,
      statText,
    };
  });
}

/**
 * Run the scenario end-to-end: engine decisions, each anchored on devnet.
 * Throws if any decision fails to anchor — seeded state must only ever
 * contain fully verified records.
 */
export async function buildDashboardState(
  onRecord?: (record: DecisionRecord) => void,
): Promise<DashboardState> {
  const feed = scenarioFeed(Date.now());
  const engine = new DecisionEngine(DEFAULT_RULES);
  const records = feed.flatMap((p) => engine.ingest(p));

  for (const record of records) {
    await anchorDecision(record);
    onRecord?.(record);
  }

  const anchored = records.filter((r) => r.anchorStatus === "anchored");
  if (anchored.length !== records.length) {
    throw new Error(
      `Seed aborted: only ${anchored.length}/${records.length} decisions anchored. ` +
        "Seeded state must only contain fully verified records.",
    );
  }

  return {
    generatedAt: new Date().toISOString(),
    network: "devnet",
    dataMode: "demo-sample",
    dataNote:
      "The decision log further down runs on labelled DEMO sample data; " +
      "its records and Solana devnet anchors are real. Real current " +
      "prices are in the LIVE snapshot section, fetched from the " +
      "CoinGecko Pro API through the custom.coingecko connector.",
    watchlist: buildWatchlist(feed, records),
    rules: DEFAULT_RULES,
    decisions: records,
    resolutions: [],
  };
}
