import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { buildDashboardState } from "./scenario.js";

/**
 * Dashboard data export.
 *
 * Runs the shared scenario pipeline (scenario.ts — the same one the API
 * server seeds from), anchors every decision on Solana devnet for real,
 * and writes the resulting records to frontend/src/data/dashboard.json so
 * the dashboard renders the agent's actual verified decision log — real
 * hashes, real tx signatures — instead of hand-typed placeholder content.
 *
 * Re-run `npm run export:dashboard` to refresh the dashboard's data; each run
 * produces a fresh set of anchored records (new timestamps + signatures).
 */

async function main() {
  const state = await buildDashboardState((record) => {
    console.log(
      `[${record.id}] ${record.symbol} status=${record.status} ` +
        `anchor=${record.anchorStatus}${record.anchorTx ? ` tx=${record.anchorTx}` : ""}`,
    );
  });

  // The static export is a read-only snapshot: it carries no resolutions
  // (those happen live, against the API server's state).
  const { resolutions: _resolutions, ...payload } = state;

  const here = dirname(fileURLToPath(import.meta.url));
  const outPath = join(
    here,
    "..",
    "..",
    "frontend",
    "src",
    "data",
    "dashboard.json",
  );
  mkdirSync(dirname(outPath), { recursive: true });
  writeFileSync(outPath, JSON.stringify(payload, null, 2) + "\n");
  console.log(
    `\nWrote ${state.decisions.length} verified records to ${outPath}`,
  );
}

main().catch((err) => {
  console.error("Dashboard export failed:", err);
  process.exit(1);
});
