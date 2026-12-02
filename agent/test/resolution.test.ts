import { test } from "node:test";
import assert from "node:assert/strict";
import { DecisionStore, ResolutionError } from "../src/resolution.js";
import { hashRecord } from "../src/engine.js";
import type { AnchorResult } from "../src/anchor.js";
import type {
  DashboardState,
  DecisionRecord,
  ResolutionRecord,
} from "../src/types.js";

/**
 * Resolution logic tests. The anchor call is stubbed — it mimics the real
 * anchorDecision's contract (sets hash/anchorTx/anchorStatus on the record,
 * returns an AnchorResult) without touching Solana devnet, so the suite
 * spends no fees and needs no network.
 */

const T0 = 1_700_000_000_000;

function pendingDecision(): DecisionRecord {
  return {
    id: "dec-9",
    timestamp: T0,
    assetId: "jupiter-exchange-solana",
    symbol: "JUP",
    ruleId: "jup-move-5pct-60m",
    triggered: true,
    status: "awaiting_approval",
    dataSeen: {
      currentPriceUsd: 0.5415,
      windowStartPriceUsd: 0.5124,
      movePct: 5.68,
      rangePct: null,
      source: "demo-sample",
    },
    explanation: "JUP fired above the auto-approve limit.",
    action: { kind: "paper_sell", assetId: "jupiter-exchange-solana", usd: 75 },
    hash: "a".repeat(64),
    anchorTx: "OriginalDecisionTx",
    anchorStatus: "anchored",
  };
}

function autoActedDecision(): DecisionRecord {
  return {
    ...pendingDecision(),
    id: "dec-8",
    status: "auto_acted",
    action: { kind: "paper_sell", assetId: "jupiter-exchange-solana", usd: 25 },
  };
}

function makeState(decisions: DecisionRecord[]): DashboardState {
  return {
    generatedAt: new Date(T0).toISOString(),
    network: "devnet",
    dataMode: "demo-sample",
    dataNote: "test state",
    watchlist: [],
    rules: [],
    decisions,
    resolutions: [],
  };
}

/** Stub anchor: same observable contract as anchorDecision, zero network. */
async function stubAnchor(
  record: DecisionRecord | ResolutionRecord,
): Promise<AnchorResult> {
  record.hash = hashRecord(record);
  record.anchorTx = `StubTx-${record.id}`;
  record.anchorStatus = "anchored";
  return {
    status: "anchored",
    txSignature: record.anchorTx,
    explorerUrl: `https://explorer.solana.com/tx/${record.anchorTx}?cluster=devnet`,
    signer: "StubSigner",
    balanceSol: 1,
  };
}

test("approve: pending decision becomes approved, resolution anchored", async () => {
  const store = new DecisionStore(
    makeState([pendingDecision()]),
    stubAnchor,
    () => T0 + 1000,
  );
  const { decision, resolution } = await store.resolve("dec-9", "approved");

  assert.equal(decision.status, "approved");
  // The original decision's own hash/anchor are untouched by resolving it.
  assert.equal(decision.hash, "a".repeat(64));
  assert.equal(decision.anchorTx, "OriginalDecisionTx");

  assert.equal(resolution.kind, "decision_resolution");
  assert.equal(resolution.decisionId, "dec-9");
  assert.equal(resolution.resolution, "approved");
  assert.equal(resolution.actor, "owner");
  assert.equal(resolution.timestamp, T0 + 1000);
  assert.equal(resolution.symbol, "JUP");
  assert.deepEqual(resolution.paperAction, {
    kind: "paper_sell",
    assetId: "jupiter-exchange-solana",
    usd: 75,
  });
  assert.match(resolution.explanation, /recorded as executed/);
  assert.match(resolution.explanation, /no real funds/i);

  // Anchored via the stub, and the stored hash really is the canonical hash
  // of the resolution record (the same scheme decision records use).
  assert.equal(resolution.anchorStatus, "anchored");
  assert.equal(resolution.anchorTx, "StubTx-res-1");
  assert.equal(resolution.hash, hashRecord(resolution));

  assert.equal(store.getState().resolutions.length, 1);
  assert.equal(store.getState().resolutions[0], resolution);
});

test("reject: decision becomes rejected and NO action is recorded as executed", async () => {
  const store = new DecisionStore(makeState([pendingDecision()]), stubAnchor);
  const { decision, resolution } = await store.resolve("dec-9", "rejected");

  assert.equal(decision.status, "rejected");
  assert.equal(resolution.resolution, "rejected");
  assert.match(resolution.explanation, /declined/);
  assert.match(resolution.explanation, /no paper action was recorded as executed/i);
  assert.doesNotMatch(resolution.explanation, /now recorded as executed/);
  assert.equal(resolution.anchorStatus, "anchored");
  assert.equal(resolution.hash, hashRecord(resolution));
});

test("invalid transition: resolving a non-pending decision is a 400", async () => {
  const store = new DecisionStore(makeState([autoActedDecision()]), stubAnchor);
  await assert.rejects(store.resolve("dec-8", "approved"), (err: unknown) => {
    assert.ok(err instanceof ResolutionError);
    assert.equal(err.status, 400);
    assert.match(err.message, /not waiting for approval/);
    assert.match(err.message, /auto_acted/);
    return true;
  });
  // Store untouched by the failed attempt.
  assert.equal(store.getState().resolutions.length, 0);
  assert.equal(store.findDecision("dec-8")?.status, "auto_acted");
});

test("invalid transition: a resolved decision cannot be resolved again", async () => {
  const store = new DecisionStore(makeState([pendingDecision()]), stubAnchor);
  await store.resolve("dec-9", "approved");
  await assert.rejects(store.resolve("dec-9", "rejected"), (err: unknown) => {
    assert.ok(err instanceof ResolutionError);
    assert.equal(err.status, 400);
    assert.match(err.message, /approved/);
    return true;
  });
  assert.equal(store.getState().resolutions.length, 1);
});

test("unknown decision id is a 404", async () => {
  const store = new DecisionStore(makeState([pendingDecision()]), stubAnchor);
  await assert.rejects(store.resolve("dec-404", "approved"), (err: unknown) => {
    assert.ok(err instanceof ResolutionError);
    assert.equal(err.status, 404);
    assert.match(err.message, /not found/);
    return true;
  });
});
