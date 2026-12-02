import type {
  DecisionRecord,
  PricePoint,
  ReplayMarking,
} from "./types.js";

/**
 * Pure helpers for historical replay — no network, no chain, fully testable.
 *
 * A replay feeds REAL historical CoinGecko prices (source "coingecko-history",
 * at their real timestamps) through the same DecisionEngine and DEFAULT_RULES
 * as the live loop, then marks every resulting record as a replay INSIDE the
 * record itself, so the anchored hash binds the marking.
 */

/** One asset's raw CoinGecko market_chart series: [unixMs, priceUsd] pairs. */
export interface HistoricalSeries {
  assetId: string;
  symbol: string;
  prices: [number, number][];
}

export interface ReplayWindow {
  /** Unix ms, inclusive. */
  startMs: number;
  /** Unix ms, inclusive. */
  endMs: number;
}

/**
 * Build the merged replay feed: every series point inside the window becomes
 * a PricePoint stamped with its REAL historical timestamp and the
 * "coingecko-history" source, all assets merged in timestamp order.
 */
export function buildReplayFeed(
  series: HistoricalSeries[],
  window: ReplayWindow,
): PricePoint[] {
  const feed: PricePoint[] = [];
  for (const s of series) {
    for (const [timestamp, priceUsd] of s.prices) {
      if (timestamp < window.startMs || timestamp > window.endMs) continue;
      feed.push({
        assetId: s.assetId,
        symbol: s.symbol,
        priceUsd,
        timestamp,
        source: "coingecko-history",
      });
    }
  }
  // Stable sort: points sharing a timestamp keep their series order.
  feed.sort((a, b) => a.timestamp - b.timestamp);
  return feed;
}

/** The marking stamped into every record a replay produces. */
export function replayMarking(
  window: ReplayWindow,
  dataSource: string,
): ReplayMarking {
  return {
    kind: "historical-replay",
    windowStartUtc: new Date(window.startMs).toISOString(),
    windowEndUtc: new Date(window.endMs).toISOString(),
    dataSource,
  };
}

/**
 * Mark an engine-produced record as a replay record, in place:
 *  - the replay marking is attached (and therefore covered by the hash),
 *  - the id gains a "rep-" prefix so replay anchors are distinguishable
 *    from live/demo anchors both in the log and in the on-chain memo,
 *  - the explanation is prefixed so a human reader can never mistake the
 *    record for a live decision.
 * Must be called BEFORE hashing/anchoring.
 */
export function markReplayRecord(
  record: DecisionRecord,
  marking: ReplayMarking,
): DecisionRecord {
  record.replay = marking;
  if (!record.id.startsWith("rep-")) record.id = `rep-${record.id}`;
  const prefix =
    `REPLAY of historical CoinGecko data ` +
    `(${marking.windowStartUtc} → ${marking.windowEndUtc} UTC) — ` +
    `this is what TailGuard would have decided at the time: `;
  if (!record.explanation.startsWith("REPLAY")) {
    record.explanation = prefix + record.explanation;
  }
  return record;
}

/** Headline stats for one asset's series inside the window. */
export function summarizeSeries(
  series: HistoricalSeries,
  window: ReplayWindow,
): {
  points: number;
  openUsd: number;
  highUsd: number;
  lowUsd: number;
  closeUsd: number;
  netPct: number;
  /** Largest absolute move between consecutive points, in %. */
  maxStepPct: number;
} {
  const pts = series.prices.filter(
    ([ts]) => ts >= window.startMs && ts <= window.endMs,
  );
  const prices = pts.map(([, p]) => p);
  let maxStepPct = 0;
  for (let i = 1; i < prices.length; i++) {
    const step = Math.abs((prices[i] - prices[i - 1]) / prices[i - 1]) * 100;
    if (step > maxStepPct) maxStepPct = step;
  }
  const open = prices[0];
  const close = prices[prices.length - 1];
  return {
    points: pts.length,
    openUsd: open,
    highUsd: Math.max(...prices),
    lowUsd: Math.min(...prices),
    closeUsd: close,
    netPct: ((close - open) / open) * 100,
    maxStepPct,
  };
}
