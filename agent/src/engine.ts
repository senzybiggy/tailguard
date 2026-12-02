import { createHash } from "node:crypto";
import type {
  DecisionRecord,
  GuardRule,
  PaperAction,
  PricePoint,
  ResolutionRecord,
} from "./types.js";
import { validateRule } from "./rules.js";

/**
 * The decision engine.
 *
 * Keeps a rolling price history per asset. Each new price point is evaluated
 * against every enabled rule for that asset and produces a DecisionRecord with
 * a plain-English explanation — whether the rule fired or not, and why.
 *
 * Human-in-the-loop: a fired rule whose paper action is at or below the rule's
 * auto-approve limit is recorded as auto_acted; anything above waits as
 * awaiting_approval. Paper actions only — the engine cannot move real funds.
 */
export class DecisionEngine {
  private history = new Map<string, PricePoint[]>();
  private counter = 0;

  constructor(private rules: GuardRule[]) {
    for (const rule of rules) {
      const problems = validateRule(rule);
      if (problems.length)
        throw new Error(`Invalid rule ${rule.id}: ${problems.join("; ")}`);
    }
  }

  /** Feed one price observation; returns one decision record per matching rule. */
  ingest(point: PricePoint): DecisionRecord[] {
    const list = this.history.get(point.assetId) ?? [];
    list.push(point);
    this.history.set(point.assetId, list);
    return this.rules
      .filter((r) => r.enabled && r.assetId === point.assetId)
      .map((rule) => this.evaluate(rule, point));
  }

  private evaluate(rule: GuardRule, point: PricePoint): DecisionRecord {
    const windowMs = rule.windowMinutes * 60_000;
    const windowPoints = (this.history.get(point.assetId) ?? []).filter(
      (p) => point.timestamp - p.timestamp <= windowMs,
    );
    const start = windowPoints[0];
    const movePct =
      start && start !== point
        ? ((point.priceUsd - start.priceUsd) / start.priceUsd) * 100
        : null;
    const prices = windowPoints.map((p) => p.priceUsd);
    const mean = prices.reduce((a, b) => a + b, 0) / prices.length;
    const rangePct =
      prices.length > 1
        ? ((Math.max(...prices) - Math.min(...prices)) / mean) * 100
        : null;

    let triggered = false;
    let metric: number | null = null;
    if (rule.type === "price_move_pct") {
      metric = movePct;
      triggered = movePct !== null && Math.abs(movePct) >= rule.thresholdPct;
    } else {
      metric = rangePct;
      triggered = rangePct !== null && rangePct >= rule.thresholdPct;
    }

    const base: Omit<DecisionRecord, "explanation" | "status" | "action"> = {
      id: `dec-${++this.counter}`,
      timestamp: point.timestamp,
      assetId: point.assetId,
      symbol: point.symbol,
      ruleId: rule.id,
      triggered,
      dataSeen: {
        currentPriceUsd: point.priceUsd,
        windowStartPriceUsd: start ? start.priceUsd : null,
        movePct,
        rangePct,
        source: point.source,
      },
    };

    if (!triggered) {
      return {
        ...base,
        status: "no_trigger",
        action: null,
        explanation: this.explainNoTrigger(rule, point, metric),
      };
    }

    // Direction: a drop proposes a paper buy-the-dip for move rules; a rise a
    // paper take-profit sell. Volatility spikes only raise an alert.
    const action: PaperAction =
      rule.type === "volatility_spike"
        ? { kind: "alert", assetId: point.assetId, usd: 0 }
        : {
            kind: (movePct ?? 0) < 0 ? "paper_buy" : "paper_sell",
            assetId: point.assetId,
            usd: rule.actionUsd,
          };
    const needsApproval =
      action.kind !== "alert" && action.usd > rule.autoApproveLimitUsd;
    return {
      ...base,
      status: needsApproval ? "awaiting_approval" : "auto_acted",
      action,
      explanation:
        this.explainTrigger(rule, point, metric) +
        (action.kind === "alert"
          ? " This rule only raises an alert, so no paper action was taken."
          : needsApproval
            ? ` The proposed paper action is $${action.usd}, which is above your $${rule.autoApproveLimitUsd} auto-approve limit, so it is waiting for your approval. No action has been taken.`
            : ` The proposed paper action is $${action.usd}, within your $${rule.autoApproveLimitUsd} auto-approve limit, so it was recorded automatically. Paper only — no real funds moved.`),
    };
  }

  private explainNoTrigger(
    rule: GuardRule,
    point: PricePoint,
    metric: number | null,
  ): string {
    const src =
      point.source === "demo-sample" ? " (demo sample data)" : "";
    if (metric === null)
      return `${point.symbol} is at $${fmt(point.priceUsd)}${src}. This is the first price seen in the ${rule.windowMinutes}-minute window, so there is not enough history yet to judge rule "${rule.id}". Nothing was done.`;
    const what =
      rule.type === "price_move_pct"
        ? `moved ${fmtPct(metric)} in the last ${rule.windowMinutes} minutes`
        : `swung across a ${fmtPct(metric)} range in the last ${rule.windowMinutes} minutes`;
    return `${point.symbol} is at $${fmt(point.priceUsd)}${src} and has ${what}. Rule "${rule.id}" needs ${rule.thresholdPct}% before it acts, so it did not fire. Nothing was done.`;
  }

  private explainTrigger(
    rule: GuardRule,
    point: PricePoint,
    metric: number | null,
  ): string {
    const src =
      point.source === "demo-sample" ? " (demo sample data)" : "";
    const what =
      rule.type === "price_move_pct"
        ? `moved ${fmtPct(metric ?? 0)} in the last ${rule.windowMinutes} minutes`
        : `swung across a ${fmtPct(metric ?? 0)} range in the last ${rule.windowMinutes} minutes`;
    return `${point.symbol} is at $${fmt(point.priceUsd)}${src} and has ${what}, which crosses the ${rule.thresholdPct}% threshold in rule "${rule.id}". The rule fired.`;
  }
}

function fmt(n: number): string {
  return n >= 1 ? n.toFixed(2) : n.toFixed(6);
}
function fmtPct(n: number): string {
  return `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;
}

/**
 * Canonical stringify — recursively sorts object keys at EVERY depth.
 *
 * The previous implementation passed the top-level key list as the
 * JSON.stringify replacer array. A replacer array is a key whitelist applied
 * at all depths, so nested keys not present at the top level were silently
 * dropped: `dataSeen` hashed as `{}` and the anchored hash did not bind the
 * price data the decision was based on. This recursive version covers the
 * full record, nested objects included.
 */
export function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value) ?? "null";
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalStringify(v)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalStringify(v)}`)
    .join(",")}}`;
}

/**
 * Canonical JSON for hashing — stable key order, hash field excluded.
 * Applies to decision records and human resolution records alike: both are
 * anchored with the same scheme so both are equally tamper-evident.
 */
export function canonicalRecord(
  record: DecisionRecord | ResolutionRecord,
): string {
  const { hash, anchorTx, anchorStatus, ...core } = record;
  return canonicalStringify(core);
}

/** sha256 hex of the canonical record. This is what gets anchored. */
export function hashRecord(record: DecisionRecord | ResolutionRecord): string {
  return createHash("sha256").update(canonicalRecord(record)).digest("hex");
}
