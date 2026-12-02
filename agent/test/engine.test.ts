import { test } from "node:test";
import assert from "node:assert/strict";
import {
  canonicalRecord,
  DecisionEngine,
  hashRecord,
} from "../src/engine.js";
import { validateRule } from "../src/rules.js";
import type { GuardRule, PricePoint } from "../src/types.js";

const MIN = 60_000;
const T0 = 1_700_000_000_000;

function pt(priceUsd: number, minutesAgo: number): PricePoint {
  return {
    assetId: "solana",
    symbol: "SOL",
    priceUsd,
    timestamp: T0 - minutesAgo * MIN,
    source: "demo-sample",
  };
}

const moveRule: GuardRule = {
  id: "r1",
  assetId: "solana",
  type: "price_move_pct",
  windowMinutes: 60,
  thresholdPct: 3,
  actionUsd: 25,
  autoApproveLimitUsd: 50,
  enabled: true,
};

test("no trigger when move is below threshold, with explanation", () => {
  const engine = new DecisionEngine([moveRule]);
  engine.ingest(pt(100, 60));
  const [rec] = engine.ingest(pt(101, 0));
  assert.equal(rec.triggered, false);
  assert.equal(rec.status, "no_trigger");
  assert.match(rec.explanation, /did not fire/);
});

test("drop beyond threshold fires and auto-acts within the limit", () => {
  const engine = new DecisionEngine([moveRule]);
  engine.ingest(pt(100, 60));
  const [rec] = engine.ingest(pt(95, 0)); // -5%
  assert.equal(rec.triggered, true);
  assert.equal(rec.status, "auto_acted");
  assert.equal(rec.action?.kind, "paper_buy");
  assert.match(rec.explanation, /rule fired/i);
});

test("fire above the auto-approve limit waits for human approval", () => {
  const engine = new DecisionEngine([{ ...moveRule, actionUsd: 75 }]);
  engine.ingest(pt(100, 60));
  const [rec] = engine.ingest(pt(105, 0)); // +5%
  assert.equal(rec.status, "awaiting_approval");
  assert.equal(rec.action?.kind, "paper_sell");
  assert.match(rec.explanation, /waiting for your approval/);
});

test("volatility spike rule fires on range and only alerts", () => {
  const volRule: GuardRule = {
    id: "r2",
    assetId: "solana",
    type: "volatility_spike",
    windowMinutes: 30,
    thresholdPct: 8,
    actionUsd: 10,
    autoApproveLimitUsd: 50,
    enabled: true,
  };
  const engine = new DecisionEngine([volRule]);
  engine.ingest(pt(100, 30));
  const [rec] = engine.ingest(pt(109, 0));
  assert.equal(rec.triggered, true);
  assert.equal(rec.action?.kind, "alert");
  assert.equal(rec.status, "auto_acted");
});

test("first point in window explains insufficient history", () => {
  const engine = new DecisionEngine([moveRule]);
  const [rec] = engine.ingest(pt(100, 0));
  assert.equal(rec.triggered, false);
  assert.match(rec.explanation, /not enough history/);
});

test("hash is stable and changes when the record changes", () => {
  const engine = new DecisionEngine([moveRule]);
  const [rec] = engine.ingest(pt(100, 0));
  const h1 = hashRecord(rec);
  assert.equal(h1, hashRecord({ ...rec }));
  assert.notEqual(h1, hashRecord({ ...rec, explanation: "different" }));
  assert.match(h1, /^[0-9a-f]{64}$/);
});

test("hash binds nested dataSeen — changing a seen price changes the hash", () => {
  const engine = new DecisionEngine([moveRule]);
  const [rec] = engine.ingest(pt(100, 0));
  const h1 = hashRecord(rec);
  // The canonical form must actually contain the nested price data —
  // under the old replacer-array stringify, dataSeen hashed as "{}".
  assert.match(canonicalRecord(rec), /"currentPriceUsd":100/);
  const priceChanged = {
    ...rec,
    dataSeen: { ...rec.dataSeen, currentPriceUsd: 101 },
  };
  assert.notEqual(hashRecord(priceChanged), h1);
  const startChanged = {
    ...rec,
    dataSeen: { ...rec.dataSeen, windowStartPriceUsd: 99 },
  };
  assert.notEqual(hashRecord(startChanged), h1);
  const moveChanged = {
    ...rec,
    dataSeen: { ...rec.dataSeen, movePct: 1.5 },
  };
  assert.notEqual(hashRecord(moveChanged), h1);
});

test("validateRule catches bad rules", () => {
  assert.ok(validateRule({ ...moveRule, thresholdPct: 0 }).length > 0);
  assert.deepEqual(validateRule(moveRule), []);
});
