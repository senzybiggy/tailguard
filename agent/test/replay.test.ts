import { test } from "node:test";
import assert from "node:assert/strict";
import {
  buildReplayFeed,
  markReplayRecord,
  replayMarking,
  summarizeSeries,
  type HistoricalSeries,
  type ReplayWindow,
} from "../src/replay-core.js";
import { DecisionEngine, hashRecord } from "../src/engine.js";
import type { GuardRule } from "../src/types.js";

const HOUR = 3_600_000;
const T0 = Date.UTC(2026, 10, 20, 7, 0, 0); // 2026-11-20T07:00:00Z
const WINDOW: ReplayWindow = { startMs: T0, endMs: T0 + 24 * HOUR };
const SOURCE =
  "CoinGecko public API, GET /coins/{id}/market_chart/range (hourly granularity)";

const solSeries: HistoricalSeries = {
  assetId: "solana",
  symbol: "SOL",
  prices: [
    [T0 - HOUR, 999], // before the window — must be filtered out
    [T0, 100],
    [T0 + HOUR, 96.24], // -3.76% — crosses the 3% rule
    [T0 + 2 * HOUR, 96.5],
    [T0 + 25 * HOUR, 1], // after the window — must be filtered out
  ],
};

test("buildReplayFeed keeps real timestamps, history source, window bounds", () => {
  const feed = buildReplayFeed([solSeries], WINDOW);
  assert.equal(feed.length, 3);
  assert.deepEqual(
    feed.map((p) => p.timestamp),
    [T0, T0 + HOUR, T0 + 2 * HOUR],
  );
  assert.ok(feed.every((p) => p.source === "coingecko-history"));
  assert.equal(feed[1].priceUsd, 96.24);
});

test("buildReplayFeed merges assets in timestamp order", () => {
  const bonk: HistoricalSeries = {
    assetId: "bonk",
    symbol: "BONK",
    prices: [
      [T0, 0.000002],
      [T0 + HOUR, 0.0000019],
    ],
  };
  const feed = buildReplayFeed([solSeries, bonk], WINDOW);
  const stamps = feed.map((p) => p.timestamp);
  assert.deepEqual(stamps, [...stamps].sort((a, b) => a - b));
  assert.equal(feed.filter((p) => p.timestamp === T0).length, 2);
});

test("replay records are marked, prefixed, and the hash binds the marking", () => {
  const rule: GuardRule = {
    id: "sol-move-3pct-60m",
    assetId: "solana",
    type: "price_move_pct",
    windowMinutes: 60,
    thresholdPct: 3,
    actionUsd: 25,
    autoApproveLimitUsd: 50,
    enabled: true,
  };
  const feed = buildReplayFeed([solSeries], WINDOW);
  const engine = new DecisionEngine([rule]);
  const records = feed.flatMap((p) => engine.ingest(p));
  const marking = replayMarking(WINDOW, SOURCE);
  const marked = records.map((r) => markReplayRecord({ ...r }, marking));

  // The -3.76% hour fired the rule and auto-acted, like the live loop.
  const fired = marked.find((r) => r.triggered);
  assert.ok(fired);
  assert.equal(fired.status, "auto_acted");
  assert.equal(fired.action?.kind, "paper_buy");

  for (const rec of marked) {
    assert.equal(rec.replay?.kind, "historical-replay");
    assert.equal(rec.replay?.windowStartUtc, "2026-11-20T07:00:00.000Z");
    assert.equal(rec.replay?.windowEndUtc, "2026-11-21T07:00:00.000Z");
    assert.ok(rec.id.startsWith("rep-dec-"));
    assert.match(rec.explanation, /^REPLAY of historical CoinGecko data/);
    // The marking is inside the hashed record: stripping or altering it
    // changes the hash, so a replay record cannot pass as a live one.
    const h = hashRecord(rec);
    const { replay: _stripped, ...unmarked } = rec;
    assert.notEqual(hashRecord(unmarked as typeof rec), h);
    const otherWindow = markReplayRecord(
      { ...records[0] },
      replayMarking({ startMs: T0, endMs: T0 + 12 * HOUR }, SOURCE),
    );
    assert.notEqual(hashRecord(otherWindow), hashRecord(marked[0]));
  }
});

test("summarizeSeries reports the real shape of the window", () => {
  const s = summarizeSeries(solSeries, WINDOW);
  assert.equal(s.points, 3);
  assert.equal(s.openUsd, 100);
  assert.equal(s.lowUsd, 96.24);
  assert.equal(s.highUsd, 100);
  assert.equal(s.closeUsd, 96.5);
  assert.ok(Math.abs(s.maxStepPct - 3.76) < 0.001);
  assert.ok(Math.abs(s.netPct - -3.5) < 0.001);
});
