import type {
  DashboardState,
  DecisionRecord,
  PaperAction,
  ResolutionRecord,
} from "./types.js";
import { anchorDecision, type AnchorResult } from "./anchor.js";

/**
 * Human-in-the-loop resolutions.
 *
 * When a decision is `awaiting_approval`, the owner resolves it through the
 * API server: approve or reject. Resolving creates a NEW ResolutionRecord —
 * who acted ("owner"), what they decided, when, and a reference to the
 * original decision — which is hashed with the same canonical scheme as
 * decision records and anchored on Solana devnet through the same
 * anchorDecision path. The original decision's own hash and anchor are NOT
 * touched: they prove what the record said at decision time; the anchored
 * resolution proves what the human then did about it.
 *
 *  - approve → the proposed paper action is recorded as executed (paper
 *    only — no real funds ever move) and the decision becomes "approved".
 *  - reject  → the decision becomes "rejected" and the resolution states
 *    explicitly that the action was declined: NO paper action is recorded
 *    as executed.
 */

export type AnchorFn = (
  record: DecisionRecord | ResolutionRecord,
) => Promise<AnchorResult>;

const defaultAnchor: AnchorFn = (record) => anchorDecision(record);

/** An error with an HTTP status the API server can return as-is. */
export class ResolutionError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
    this.name = "ResolutionError";
  }
}

function actionText(action: PaperAction | null): string {
  if (!action) return "the proposed action";
  if (action.kind === "alert") return "the alert";
  const kind = action.kind === "paper_buy" ? "paper buy" : "paper sell";
  return `the ${kind} of $${action.usd}`;
}

export class DecisionStore {
  private counter: number;
  private inFlight = new Set<string>();

  constructor(
    private state: DashboardState,
    private anchor: AnchorFn = defaultAnchor,
    private now: () => number = Date.now,
  ) {
    // Continue numbering after any resolutions already in the state.
    this.counter = state.resolutions.length;
  }

  getState(): DashboardState {
    return this.state;
  }

  findDecision(id: string): DecisionRecord | undefined {
    return this.state.decisions.find((d) => d.id === id);
  }

  /**
   * Resolve a pending decision. Throws ResolutionError (404 unknown id,
   * 400 not pending, 409 already being resolved) — the store is unchanged
   * in every error case.
   */
  async resolve(
    decisionId: string,
    resolution: "approved" | "rejected",
  ): Promise<{ decision: DecisionRecord; resolution: ResolutionRecord }> {
    const decision = this.findDecision(decisionId);
    if (!decision) {
      throw new ResolutionError(404, `decision "${decisionId}" not found`);
    }
    if (decision.status !== "awaiting_approval") {
      throw new ResolutionError(
        400,
        `decision "${decisionId}" is not waiting for approval ` +
          `(current status: "${decision.status}") — only a decision in ` +
          `"awaiting_approval" can be approved or rejected`,
      );
    }
    if (this.inFlight.has(decisionId)) {
      throw new ResolutionError(
        409,
        `decision "${decisionId}" is already being resolved — wait for that to finish`,
      );
    }

    this.inFlight.add(decisionId);
    try {
      const record: ResolutionRecord = {
        id: `res-${++this.counter}`,
        kind: "decision_resolution",
        decisionId: decision.id,
        resolution,
        actor: "owner",
        timestamp: this.now(),
        assetId: decision.assetId,
        symbol: decision.symbol,
        paperAction: decision.action,
        explanation:
          resolution === "approved"
            ? `You approved ${actionText(decision.action)} proposed by decision ${decision.id} (${decision.symbol}, rule "${decision.ruleId}"). The paper action is now recorded as executed. Paper only — no real funds moved.`
            : `You rejected ${actionText(decision.action)} proposed by decision ${decision.id} (${decision.symbol}, rule "${decision.ruleId}"). The action was declined — no paper action was recorded as executed, and nothing else was done.`,
      };

      // Anchor first, mutate second: if anchoring itself ever threw (it is
      // designed not to), the store would stay untouched and still pending.
      await this.anchor(record);

      decision.status = resolution;
      this.state.resolutions.push(record);
      return { decision, resolution: record };
    } finally {
      this.inFlight.delete(decisionId);
    }
  }
}
