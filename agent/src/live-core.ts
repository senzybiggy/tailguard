import type {
  DecisionRecord,
  LiveMarking,
  PricePoint,
} from "./types.js";
import type { HistoricalSeries, ReplayWindow } from "./replay-core.js";

/**
 * Pure helpers for the live pass — no network, no chain, fully testable.
 *
 * A live pass feeds REAL current CoinGecko Pro API prices (source
 * "coingecko-live", at their real timestamps) through the same
 * DecisionEngine and DEFAULT_RULES as the demo loop, then marks every
 * resulting record as a live record INSIDE the record itself, so the
 * anchored hash binds the marking — mirroring the replay marking scheme.
 *
 * The API key is never here: prices arrive via the custom.coingecko
 * connector helper (see live.ts), which holds only a credential surrogate.
 */

/**
 * Build the merged live feed: every series point inside the window becomes
 * a PricePoint stamped with its REAL timestamp and the "coingecko-live"
 * source, all assets merged in timestamp order.
 */
export function buildLiveFeed(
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
        source: "coingecko-live",
      });
    }
  }
  // Stable sort: points sharing a timestamp keep their series order.
  feed.sort((a, b) => a.timestamp - b.timestamp);
  return feed;
}

/** The marking stamped into every record a live pass produces. */
export function liveMarking(
  window: ReplayWindow,
  fetchedAtMs: number,
  dataSource: string,
): LiveMarking {
  return {
    kind: "live-snapshot",
    fetchedAtUtc: new Date(fetchedAtMs).toISOString(),
    windowStartUtc: new Date(window.startMs).toISOString(),
    windowEndUtc: new Date(window.endMs).toISOString(),
    dataSource,
  };
}

/**
 * Mark an engine-produced record as a live record, in place:
 *  - the live marking is attached (and therefore covered by the hash),
 *  - the id gains a "live-" prefix so live anchors are distinguishable
 *    from demo/replay anchors both in the log and in the on-chain memo,
 *  - the explanation is prefixed so a human reader can never mistake the
 *    record for a demo or replay decision.
 * Must be called BEFORE hashing/anchoring.
 */
export function markLiveRecord(
  record: DecisionRecord,
  marking: LiveMarking,
): DecisionRecord {
  record.live = marking;
  if (!record.id.startsWith("live-")) record.id = `live-${record.id}`;
  const prefix =
    `LIVE CoinGecko data (fetched ${marking.fetchedAtUtc} UTC) — `;
  if (!record.explanation.startsWith("LIVE")) {
    record.explanation = prefix + record.explanation;
  }
  return record;
}
