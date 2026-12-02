import { test } from "node:test";
import assert from "node:assert/strict";
import { buildLiveFeed, liveMarking, markLiveRecord } from "../src/live-core.js";
import { hashRecord } from "../src/engine.js";
import type { DecisionRecord } from "../src/types.js";
import type { HistoricalSeries, ReplayWindow } from "../src/replay-core.js";

const WINDOW: ReplayWindow = { startMs: 1_000_000, endMs: 2_000_000 };

function series(assetId: string, symbol: string, prices: [number, number][]): HistoricalSeries {
  return { assetId, symbol, prices };
}

test("buildLiveFeed tags points coingecko-live, filters the window, sorts by time", () => {
  const feed = buildLiveFeed(
    [
      series("solana", "SOL", [
        [500_000, 70], // before window — excluded
        [1_500_000, 71],
        [1_200_000, 70.5],
        [2_500_000, 72], // after window — excluded
      ]),
      series("bonk", "BONK", [[1_300_000, 0.000002]]),
    ],
    WINDOW,
  );
  assert.equal(feed.length, 3);
  assert.deepEqual(
    feed.map((p) => p.timestamp),
    [1_200_000, 1_300_000, 1_500_000],
  );
  assert.ok(feed.every((p) => p.source === "coingecko-live"));
});

test("markLiveRecord prefixes the id, stamps the marking, and the hash binds it", () => {
  const marking = liveMarking(WINDOW, 1_800_000, "test source");
  const record: DecisionRecord = {
    id: "dec-7",
    timestamp: 1_500_000,
    assetId: "solana",
    symbol: "SOL",
    ruleId: "sol-move-3pct-60m",
    triggered: false,
    status: "no_trigger",
    dataSeen: {
      currentPriceUsd: 71,
      windowStartPriceUsd: 70.5,
      movePct: 0.71,
      rangePct: 0.71,
      source: "coingecko-live",
    },
    explanation: "SOL is at $71. Nothing was done.",
    action: null,
  };
  const hashBefore = hashRecord(record);
  markLiveRecord(record, marking);
  assert.equal(record.id, "live-dec-7");
  assert.equal(record.live?.kind, "live-snapshot");
  assert.equal(record.live?.fetchedAtUtc, new Date(1_800_000).toISOString());
  assert.ok(record.explanation.startsWith("LIVE CoinGecko data (fetched "));
  assert.notEqual(hashRecord(record), hashBefore);

  // Idempotent: a second marking pass must not double-prefix.
  markLiveRecord(record, marking);
  assert.equal(record.id, "live-dec-7");
  assert.equal(record.explanation.match(/LIVE CoinGecko data/g)?.length, 1);
});
