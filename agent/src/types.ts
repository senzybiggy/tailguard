/** Shared types for the TailGuard agent loop. */

/** One observed price for a watchlist asset at a moment in time. */
export interface PricePoint {
  /** CoinGecko coin id, e.g. "solana". */
  assetId: string;
  /** Display symbol, e.g. "SOL". */
  symbol: string;
  priceUsd: number;
  /** 24h % change if the source provided it. */
  change24hPct?: number;
  /** 24h volume in USD if the source provided it. */
  volume24hUsd?: number;
  /** Unix ms when this price was observed. */
  timestamp: number;
  /**
   * Where the price came from: the live API, historical API data replayed
   * later, or labelled demo data.
   */
  source: "coingecko-live" | "coingecko-history" | "demo-sample";
}

export type RuleType = "price_move_pct" | "volatility_spike";

/**
 * A user-set guard rule for one watchlist asset.
 * Paper actions only — a rule can never move real funds.
 */
export interface GuardRule {
  id: string;
  assetId: string;
  type: RuleType;
  /** Look-back window the move/volatility is measured over, in minutes. */
  windowMinutes: number;
  /**
   * For price_move_pct: absolute % move over the window that fires the rule.
   * For volatility_spike: (max-min)/mean % range over the window that fires it.
   */
  thresholdPct: number;
  /** Paper action size in USD when the rule fires. */
  actionUsd: number;
  /**
   * Actions at or below this USD size are auto-recorded.
   * Anything above waits for explicit human approval.
   */
  autoApproveLimitUsd: number;
  enabled: boolean;
}

export type DecisionStatus =
  | "no_trigger" // evaluated, rule did not fire — logged with the reason why not
  | "auto_acted" // fired, within the auto-approve limit — paper action recorded
  | "awaiting_approval" // fired, above the limit — waits for a human
  | "approved" // was awaiting_approval; the owner approved it (see ResolutionRecord)
  | "rejected"; // was awaiting_approval; the owner rejected it (see ResolutionRecord)

/** A paper action the agent proposes or records. Never a real trade. */
export interface PaperAction {
  kind: "paper_buy" | "paper_sell" | "alert";
  assetId: string;
  usd: number;
}

/**
 * Marking carried INSIDE a decision record when the record was produced by
 * replaying historical data rather than watching live prices. Because it is
 * part of the record, the anchored hash binds it: a replay record cannot be
 * passed off as a live one without breaking its hash.
 */
export interface ReplayMarking {
  kind: "historical-replay";
  /** ISO-8601 UTC start of the historical window that was replayed. */
  windowStartUtc: string;
  /** ISO-8601 UTC end of the historical window that was replayed. */
  windowEndUtc: string;
  /** Exact data source: provider + endpoint + granularity. */
  dataSource: string;
}

/**
 * Marking carried INSIDE a decision record when the record was produced by
 * a live pass over real current CoinGecko Pro API data (fetched through the
 * custom.coingecko connector — the agent never holds the API key). Because
 * it is part of the record, the anchored hash binds it: a live record
 * cannot be passed off as demo or replay, or the other way round.
 */
export interface LiveMarking {
  kind: "live-snapshot";
  /** ISO-8601 UTC moment the live data was fetched. */
  fetchedAtUtc: string;
  /** ISO-8601 UTC start of the recent window the series covers. */
  windowStartUtc: string;
  /** ISO-8601 UTC end of the recent window the series covers. */
  windowEndUtc: string;
  /** Exact data source: provider + endpoint + granularity. */
  dataSource: string;
}

export interface DecisionRecord {
  id: string;
  timestamp: number;
  assetId: string;
  symbol: string;
  ruleId: string;
  triggered: boolean;
  status: DecisionStatus;
  /** The exact price data the engine saw when it decided. */
  dataSeen: {
    currentPriceUsd: number;
    windowStartPriceUsd: number | null;
    movePct: number | null;
    rangePct: number | null;
    source: PricePoint["source"];
  };
  /** Plain-English explanation a non-trader can follow. */
  explanation: string;
  action: PaperAction | null;
  /**
   * Present only on records produced by a historical replay. Absent on
   * live/demo records — that absence is itself part of the hashed record.
   */
  replay?: ReplayMarking;
  /**
   * Present only on records produced by a live pass over real CoinGecko
   * data. Absent on demo/replay records — that absence is itself part of
   * the hashed record.
   */
  live?: LiveMarking;
  /** sha256 of the canonical record — this is what gets anchored on-chain. */
  hash?: string;
  /** Solana devnet transaction signature once anchored. */
  anchorTx?: string;
  anchorStatus?: "anchored" | "blocked" | "unconfirmed" | "skipped";
}

/**
 * A human resolution of a decision that was `awaiting_approval`.
 *
 * Created when the owner approves or rejects a pending decision via the API
 * server. It is a record in its own right: it references the original
 * decision (whose own hash/anchor stay exactly as they were at decision
 * time), and it is hashed with the same canonical scheme and anchored on
 * Solana devnet the same way, so the human's call is just as tamper-evident
 * as the agent's decisions.
 *
 * On "approved", the referenced paper action is recorded as executed
 * (paper only — no real funds ever move). On "rejected", the resolution
 * states explicitly that the action was declined and NO paper action was
 * recorded as executed.
 */
export interface ResolutionRecord {
  id: string;
  kind: "decision_resolution";
  /** Id of the DecisionRecord this resolves. */
  decisionId: string;
  /** What the human decided. */
  resolution: "approved" | "rejected";
  /** Who acted. The dashboard's owner is the only human in the loop. */
  actor: "owner";
  /** Unix ms when the human acted. */
  timestamp: number;
  /** Asset context copied from the original decision, for display. */
  assetId: string;
  symbol: string;
  /** The paper action the original decision proposed. */
  paperAction: PaperAction | null;
  /** Plain-English statement of what this resolution means. */
  explanation: string;
  /** sha256 of the canonical record — this is what gets anchored on-chain. */
  hash?: string;
  /** Solana devnet transaction signature once anchored. */
  anchorTx?: string;
  anchorStatus?: "anchored" | "blocked" | "unconfirmed" | "skipped";
}

/** One watchlist row as rendered by the dashboard (built by the export). */
export interface WatchlistEntry {
  assetId: string;
  symbol: string;
  name: string;
  priceUsd: number;
  priceText: string;
  observedAt: number;
  source: PricePoint["source"];
  statText: string;
}

/**
 * The full dashboard state: the export payload plus any human resolutions.
 * This is what GET /api/state returns and what the server persists.
 */
export interface DashboardState {
  generatedAt: string;
  network: string;
  dataMode: string;
  dataNote: string;
  watchlist: WatchlistEntry[];
  rules: GuardRule[];
  decisions: DecisionRecord[];
  resolutions: ResolutionRecord[];
}
