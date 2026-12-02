import { Connection } from "@solana/web3.js";
import { execFile } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import type { DecisionRecord, WatchlistEntry } from "./types.js";
import { DEFAULT_RULES, DEFAULT_WATCHLIST } from "./rules.js";
import { DecisionEngine } from "./engine.js";
import { anchorDecision, loadOrCreateKeypair, DEVNET_RPC } from "./anchor.js";
import type { HistoricalSeries, ReplayWindow } from "./replay-core.js";
import { buildLiveFeed, liveMarking, markLiveRecord } from "./live-core.js";

/**
 * Live pass — "what is TailGuard doing with REAL prices right now?"
 *
 * Fetches real current prices and the last ~3 hours of price history for
 * the watchlist from the CoinGecko Pro API (Analyst plan) and runs the
 * series through the same DecisionEngine + DEFAULT_RULES as every other
 * mode, at the prices' real timestamps. Every record is marked as a live
 * record inside the record itself (the anchored hash binds the marking),
 * anchored on Solana devnet, and exported to frontend/src/data/live.json
 * for the dashboard's LIVE section — kept strictly separate from the demo
 * decision log and the historical replay.
 *
 * THE AGENT NEVER HOLDS THE API KEY. All CoinGecko calls go through the
 * custom.coingecko connector helper
 * (~/workspace/custom-connectors/custom.coingecko/bin/coingecko.py), which
 * carries only an `hsurr:` credential surrogate. Muse swaps in the
 * real Analyst key on egress to pro-api.coingecko.com. No key is read,
 * printed, logged or written anywhere in this process.
 */

const execFileAsync = promisify(execFile);

const HELPER = join(
  dirname(fileURLToPath(import.meta.url)),
  "..",
  "..",
  "..",
  "custom-connectors",
  "custom.coingecko",
  "bin",
  "coingecko.py",
);

const WINDOW_HOURS = 3;
const DATA_SOURCE =
  "CoinGecko Pro API via the custom.coingecko connector helper, " +
  "GET /coins/{id}/market_chart/range (5-minute granularity) — " +
  "the agent never holds the API key";

const ASSET_NAMES: Record<string, string> = {
  solana: "Solana",
  "jupiter-exchange-solana": "Jupiter",
  bonk: "Bonk",
};

interface PriceSnapshot {
  usd: number;
  usd_24h_change?: number;
  usd_24h_vol?: number;
  last_updated_at?: number;
}

/** Run one connector-helper command and parse its JSON stdout. */
async function helperJson<T>(args: string[]): Promise<T> {
  const { stdout } = await execFileAsync("python3", [HELPER, ...args], {
    maxBuffer: 16 * 1024 * 1024,
    timeout: 120_000,
  });
  return JSON.parse(stdout) as T;
}

function fmtPrice(n: number): string {
  return n >= 1 ? n.toFixed(2) : String(Number(n.toPrecision(3)));
}
function fmtPct(n: number): string {
  return `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;
}

async function main() {
  const here = dirname(fileURLToPath(import.meta.url));

  const toSec = Math.floor(Date.now() / 1000);
  const fromSec = toSec - WINDOW_HOURS * 3600;
  const window: ReplayWindow = {
    startMs: fromSec * 1000,
    endMs: toSec * 1000,
  };

  console.log("=".repeat(72));
  console.log("TailGuard LIVE PASS — real CoinGecko Pro API data, real devnet anchors");
  console.log(
    `Window: ${new Date(window.startMs).toISOString()} → ${new Date(window.endMs).toISOString()} (UTC)`,
  );
  console.log("=".repeat(72));

  // Current prices for the watchlist snapshot (one call for all assets).
  const ids = DEFAULT_WATCHLIST.map((a) => a.assetId).join(",");
  const snapshot = await helperJson<Record<string, PriceSnapshot>>([
    "price",
    "--ids",
    ids,
  ]);
  for (const { assetId, symbol } of DEFAULT_WATCHLIST) {
    const s = snapshot[assetId];
    if (!s?.usd) throw new Error(`CoinGecko returned no price for ${assetId}`);
    console.log(
      `${symbol}: $${s.usd} now` +
        (s.usd_24h_change !== undefined
          ? ` (${fmtPct(s.usd_24h_change)} in 24h)`
          : ""),
    );
  }

  // Recent history per asset, through the same connector helper.
  const series: HistoricalSeries[] = [];
  for (const { assetId, symbol } of DEFAULT_WATCHLIST) {
    const body = await helperJson<{ prices?: [number, number][] }>([
      "market-chart-range",
      "--id",
      assetId,
      "--from",
      String(fromSec),
      "--to",
      String(toSec),
    ]);
    if (!body.prices?.length)
      throw new Error(`CoinGecko returned no price history for ${assetId}`);
    series.push({ assetId, symbol, prices: body.prices });
    console.log(`${symbol}: ${body.prices.length} history points`);
  }
  const fetchedAtMs = Date.now();
  const fetchedAt = new Date(fetchedAtMs).toISOString();

  const feed = buildLiveFeed(series, window);
  console.log(`\nLive feed: ${feed.length} price points at real timestamps`);

  const engine = new DecisionEngine(DEFAULT_RULES);
  const marking = liveMarking(window, fetchedAtMs, DATA_SOURCE);
  const records: DecisionRecord[] = feed
    .flatMap((p) => engine.ingest(p))
    .map((r) => markLiveRecord(r, marking));

  const triggered = records.filter((r) => r.triggered);
  console.log(
    `Decisions: ${records.length} | triggered: ${triggered.length} ` +
      `(${triggered.map((r) => `${r.id} ${r.symbol} ${r.status}`).join("; ") || "none"})`,
  );

  // Anchor everything, a few at a time — anchorDecision never throws, so a
  // single failure lands in that record's anchorStatus instead of the run.
  const connection = new Connection(DEVNET_RPC, "confirmed");
  const signer = loadOrCreateKeypair();
  for (let i = 0; i < records.length; i += 3) {
    await Promise.all(
      records
        .slice(i, i + 3)
        .map((r) => anchorDecision(r, { connection, signer })),
    );
    console.log(
      `  anchored ${Math.min(i + 3, records.length)}/${records.length}…`,
    );
  }

  const anchored = records.filter((r) => r.anchorStatus === "anchored");
  if (anchored.length !== records.length) {
    const bad = records
      .filter((r) => r.anchorStatus !== "anchored")
      .map((r) => `${r.id}=${r.anchorStatus}`)
      .join(", ");
    console.error(
      `Live export aborted: only ${anchored.length}/${records.length} anchored (${bad}). ` +
        "The dashboard must only ship fully verified records.",
    );
    process.exit(1);
  }

  const watchlist: WatchlistEntry[] = DEFAULT_WATCHLIST.map(
    ({ assetId, symbol }) => {
      const s = snapshot[assetId];
      return {
        assetId,
        symbol,
        name: ASSET_NAMES[assetId] ?? symbol,
        priceUsd: s.usd,
        priceText: `$${fmtPrice(s.usd)}`,
        observedAt: (s.last_updated_at ?? toSec) * 1000,
        source: "coingecko-live" as const,
        statText:
          s.usd_24h_change !== undefined
            ? `${fmtPct(s.usd_24h_change)} in 24h`
            : "",
      };
    },
  );

  const payload = {
    generatedAt: new Date().toISOString(),
    network: "devnet",
    kind: "live-snapshot",
    fetchedAt,
    window: {
      startUtc: new Date(window.startMs).toISOString(),
      endUtc: new Date(window.endMs).toISOString(),
      label: `the last ${WINDOW_HOURS} hours, fetched ${fetchedAt} UTC`,
    },
    dataSource: {
      provider:
        "CoinGecko Pro API (Analyst plan) via the custom.coingecko connector — " +
        "the agent never holds the API key",
      endpoints: [
        "GET /api/v3/simple/price (current prices)",
        ...DEFAULT_WATCHLIST.map(
          ({ assetId }) =>
            `GET /api/v3/coins/${assetId}/market_chart/range (recent history)`,
        ),
      ],
      granularity:
        "5 minutes (the Pro API granularity for a 3-hour range)",
      fetchedAt,
      attribution: "Live data by CoinGecko API",
    },
    notes: [
      "This is a snapshot of one live pass over real prices, taken at the " +
        "fetch time above. It is not a continuous feed — run " +
        "`npm run live` in agent/ to take a fresh one.",
      "Any live decision shown as waiting for approval is part of this " +
        "snapshot record. Approvals happen in the interactive server flow, " +
        "not from a snapshot.",
    ],
    watchlist,
    rules: DEFAULT_RULES,
    decisions: records,
  };

  const outPath = join(here, "..", "..", "frontend", "src", "data", "live.json");
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(payload, null, 2) + "\n");

  console.log("\n" + "=".repeat(72));
  console.log(
    `LIVE PASS COMPLETE: ${records.length} decisions, ${triggered.length} triggered, ` +
      `${anchored.length}/${records.length} anchored on devnet.`,
  );
  console.log(`Wrote ${outPath}`);
}

main().catch((err) => {
  console.error("Live pass failed:", err);
  process.exit(1);
});
