import type { GuardRule } from "./types.js";

/** Validate a user-set guard rule. Returns a list of problems (empty = valid). */
export function validateRule(rule: GuardRule): string[] {
  const problems: string[] = [];
  if (!rule.id) problems.push("rule id is required");
  if (!rule.assetId) problems.push("assetId is required");
  if (rule.windowMinutes <= 0) problems.push("windowMinutes must be > 0");
  if (rule.thresholdPct <= 0) problems.push("thresholdPct must be > 0");
  if (rule.actionUsd < 0) problems.push("actionUsd must be >= 0");
  if (rule.autoApproveLimitUsd < 0)
    problems.push("autoApproveLimitUsd must be >= 0");
  return problems;
}

/** Default watchlist rules used by the demo and as UI starting points. */
export const DEFAULT_RULES: GuardRule[] = [
  {
    id: "sol-move-3pct-60m",
    assetId: "solana",
    type: "price_move_pct",
    windowMinutes: 60,
    thresholdPct: 3,
    actionUsd: 25,
    autoApproveLimitUsd: 50,
    enabled: true,
  },
  {
    id: "jup-move-5pct-60m",
    assetId: "jupiter-exchange-solana",
    type: "price_move_pct",
    windowMinutes: 60,
    thresholdPct: 5,
    actionUsd: 75, // above the auto-approve limit on purpose: demos the approval path
    autoApproveLimitUsd: 50,
    enabled: true,
  },
  {
    id: "bonk-vol-8pct-30m",
    assetId: "bonk",
    type: "volatility_spike",
    windowMinutes: 30,
    thresholdPct: 8,
    actionUsd: 10,
    autoApproveLimitUsd: 50,
    enabled: true,
  },
];

/** Default watchlist: Solana-ecosystem assets (CoinGecko ids + symbols). */
export const DEFAULT_WATCHLIST: { assetId: string; symbol: string }[] = [
  { assetId: "solana", symbol: "SOL" },
  { assetId: "jupiter-exchange-solana", symbol: "JUP" },
  { assetId: "bonk", symbol: "BONK" },
];
