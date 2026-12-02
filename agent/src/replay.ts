import { Connection } from "@solana/web3.js";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { DecisionRecord } from "./types.js";
import { DEFAULT_RULES, DEFAULT_WATCHLIST } from "./rules.js";
import { DecisionEngine } from "./engine.js";
import { anchorDecision, loadOrCreateKeypair, DEVNET_RPC } from "./anchor.js";
import {
  buildReplayFeed,
  markReplayRecord,
  replayMarking,
  summarizeSeries,
  type HistoricalSeries,
  type ReplayWindow,
} from "./replay-core.js";

/**
 * Historical replay — "what would TailGuard have done during a real crash?"
 *
 * Replays REAL historical CoinGecko prices for one volatile 24h window
 * through the same DecisionEngine + DEFAULT_RULES as the live loop, marks
 * every record as a replay inside the record itself (the anchored hash
 * binds the marking), anchors every record on Solana devnet, and exports
 * the result to frontend/src/data/replay.json for the dashboard's replay
 * section — kept strictly separate from the live/demo decision log.
 *
 * Data: CoinGecko PUBLIC API (no key), market_chart/range endpoints. The
 * raw API responses are cached verbatim under agent/replay-data/ so the
 * run is reproducible without hammering the public API; delete the cache
 * to force a fresh fetch. The public API serves historical ranges at
 * HOURLY granularity — that is the real granularity of this replay, and
 * the export says so.
 *
 * The window: Fri 20 Nov 2026 07:00 UTC → Sat 21 Nov 2026 07:00 UTC.
 * Chosen by scanning 30 days of SOL history for the 24h window with the
 * most hourly moves crossing the 3% rule threshold: SOL fell from $72.82
 * to a $65.35 low (-10.3% peak-to-trough, net -6.40%) with three hours
 * crossing 3% (-3.76%, -3.35%, +4.29% bounce). A real crash day, not a
 * cherry-picked calm one.
 */

const FROM_SEC = 1_795_158_000; // 2026-11-20T07:00:00Z
const TO_SEC = 1_795_244_400; //   2026-11-21T07:00:00Z
const WINDOW: ReplayWindow = { startMs: FROM_SEC * 1000, endMs: TO_SEC * 1000 };
const PUBLIC_BASE = "https://api.coingecko.com/api/v3";

const ASSET_NAMES: Record<string, string> = {
  solana: "Solana",
  "jupiter-exchange-solana": "Jupiter",
  bonk: "Bonk",
};

function endpointFor(assetId: string): string {
  return (
    `${PUBLIC_BASE}/coins/${assetId}/market_chart/range` +
    `?vs_currency=usd&from=${FROM_SEC}&to=${TO_SEC}`
  );
}

const DATA_SOURCE =
  "CoinGecko public API, GET /coins/{id}/market_chart/range (hourly granularity)";

interface LoadedSeries {
  series: HistoricalSeries;
  fetchedAt: string;
  fromCache: boolean;
}

/** Load one asset's raw series from the verbatim cache, or fetch it live. */
async function loadSeries(
  assetId: string,
  symbol: string,
  cacheDir: string,
): Promise<LoadedSeries> {
  const cachePath = join(cacheDir, `${assetId}-raw.json`);
  if (existsSync(cachePath)) {
    const parsed = JSON.parse(readFileSync(cachePath, "utf8")) as {
      prices?: [number, number][];
    };
    if (parsed.prices?.length) {
      return {
        series: { assetId, symbol, prices: parsed.prices },
        fetchedAt: statSync(cachePath).mtime.toISOString(),
        fromCache: true,
      };
    }
  }
  const res = await fetch(endpointFor(assetId), {
    headers: { accept: "application/json" },
  });
  if (!res.ok) throw new Error(`CoinGecko HTTP ${res.status} for ${assetId}`);
  const body = (await res.json()) as { prices?: [number, number][] };
  if (!body.prices?.length)
    throw new Error(`CoinGecko returned no prices for ${assetId}`);
  mkdirSync(cacheDir, { recursive: true });
  writeFileSync(cachePath, JSON.stringify(body) + "\n");
  return {
    series: { assetId, symbol, prices: body.prices },
    fetchedAt: new Date().toISOString(),
    fromCache: false,
  };
}

function fmtUsd(n: number): string {
  return n >= 1 ? `$${n.toFixed(2)}` : `$${n.toFixed(8)}`;
}
function fmtPct(n: number): string {
  return `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;
}

async function main() {
  const here = dirname(fileURLToPath(import.meta.url));
  const cacheDir = join(here, "..", "replay-data");

  console.log("=".repeat(72));
  console.log("TailGuard REPLAY — real historical CoinGecko data, real devnet anchors");
  console.log(
    `Window: ${new Date(WINDOW.startMs).toISOString()} → ${new Date(WINDOW.endMs).toISOString()} (UTC)`,
  );
  console.log("=".repeat(72));

  const loaded: LoadedSeries[] = [];
  for (const { assetId, symbol } of DEFAULT_WATCHLIST) {
    loaded.push(await loadSeries(assetId, symbol, cacheDir));
    const l = loaded[loaded.length - 1];
    console.log(
      `${symbol}: ${l.series.prices.length} points ` +
        `(${l.fromCache ? "verbatim cache, fetched " + l.fetchedAt : "fetched live just now"})`,
    );
    // Be gentle with the public API when actually fetching.
    if (!l.fromCache) await new Promise((r) => setTimeout(r, 6000));
  }
  const fetchedAt = loaded
    .map((l) => l.fetchedAt)
    .sort()
    .slice(-1)[0];

  const feed = buildReplayFeed(
    loaded.map((l) => l.series),
    WINDOW,
  );
  console.log(`\nReplay feed: ${feed.length} price points at real timestamps`);

  const engine = new DecisionEngine(DEFAULT_RULES);
  const marking = replayMarking(WINDOW, DATA_SOURCE);
  const records: DecisionRecord[] = feed
    .flatMap((p) => engine.ingest(p))
    .map((r) => markReplayRecord(r, marking));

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
      `Replay export aborted: only ${anchored.length}/${records.length} anchored (${bad}). ` +
        "The dashboard must only ship fully verified records.",
    );
    process.exit(1);
  }

  const assets = loaded.map(({ series }) => {
    const s = summarizeSeries(series, WINDOW);
    return {
      assetId: series.assetId,
      symbol: series.symbol,
      name: ASSET_NAMES[series.assetId] ?? series.symbol,
      points: s.points,
      openUsd: s.openUsd,
      highUsd: s.highUsd,
      lowUsd: s.lowUsd,
      closeUsd: s.closeUsd,
      openText: fmtUsd(s.openUsd),
      highText: fmtUsd(s.highUsd),
      lowText: fmtUsd(s.lowUsd),
      closeText: fmtUsd(s.closeUsd),
      netPct: s.netPct,
      netText: fmtPct(s.netPct),
      maxStepPct: s.maxStepPct,
      maxStepText: `${s.maxStepPct.toFixed(2)}%`,
    };
  });

  const notes: string[] = [
    "Granularity: CoinGecko's public API serves historical ranges at hourly " +
      "granularity, so this replay evaluates one price per hour per asset — " +
      "the real granularity of the source data, not a sampling choice.",
  ];
  const bonk = records.filter((r) => r.assetId === "bonk");
  if (
    bonk.length > 0 &&
    bonk.every((r) => !r.triggered && r.dataSeen.movePct === null)
  ) {
    notes.push(
      "BONK's rule measures a 30-minute window. At hourly granularity each " +
        "30-minute window holds a single price, so the engine honestly " +
        "reports insufficient history for every BONK evaluation instead of " +
        "inventing one — even though BONK fell " +
        `${fmtPct(assets.find((a) => a.assetId === "bonk")?.netPct ?? 0)} across the day.`,
    );
  }
  const jup = records.filter((r) => r.assetId === "jupiter-exchange-solana");
  const jupStats = assets.find((a) => a.assetId === "jupiter-exchange-solana");
  if (jup.length > 0 && jup.every((r) => !r.triggered) && jupStats) {
    notes.push(
      `JUP's sharpest single hour in the window was ${jupStats.maxStepText} — ` +
        "real pain, but short of its 5% rule threshold, so the JUP rule " +
        "honestly never fired.",
    );
  }

  const payload = {
    generatedAt: new Date().toISOString(),
    network: "devnet",
    kind: "historical-replay",
    window: {
      startUtc: new Date(WINDOW.startMs).toISOString(),
      endUtc: new Date(WINDOW.endMs).toISOString(),
      label:
        "Fri 20 Nov 2026, 07:00 UTC → Sat 21 Nov 2026, 07:00 UTC — " +
        "the SOL crash day: $72.82 open, $65.35 low, three hours crossing 3%",
    },
    dataSource: {
      provider: "CoinGecko public API (no key)",
      endpoints: DEFAULT_WATCHLIST.map(({ assetId }) => endpointFor(assetId)),
      granularity:
        "hourly (the granularity the public API serves for historical ranges)",
      fetchedAt,
      cachedRaw:
        "Raw API responses cached verbatim in agent/replay-data/ for reproducibility",
      attribution: "Replay — historical data by CoinGecko API",
    },
    assets,
    notes,
    rules: DEFAULT_RULES,
    decisions: records,
  };

  const outPath = join(
    here,
    "..",
    "..",
    "frontend",
    "src",
    "data",
    "replay.json",
  );
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(payload, null, 2) + "\n");

  console.log("\n" + "=".repeat(72));
  console.log(
    `REPLAY COMPLETE: ${records.length} decisions, ${triggered.length} triggered, ` +
      `${anchored.length}/${records.length} anchored on devnet.`,
  );
  console.log(`Wrote ${outPath}`);
}

main().catch((err) => {
  console.error("Replay failed:", err);
  process.exit(1);
});
