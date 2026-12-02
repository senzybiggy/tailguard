import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import type { DashboardState } from "./types.js";
import { buildDashboardState } from "./scenario.js";
import { DecisionStore, ResolutionError } from "./resolution.js";

/**
 * TailGuard API server — makes the dashboard interactive.
 *
 * Holds the current dashboard state (seeded from the same export pipeline
 * that produces frontend/src/data/dashboard.json) and serves:
 *
 *   GET  /api/state                      → watchlist, rules, decisions,
 *                                          resolutions, the replay payload
 *                                          and the live snapshot payload
 *                                          (both kept separate, as in the
 *                                          static export)
 *   POST /api/decisions/:id/approve      → owner approves a pending decision
 *   POST /api/decisions/:id/reject       → owner rejects a pending decision
 *
 * Approving/rejecting creates a resolution record, hashes it with the same
 * canonical scheme as decision records, and anchors it on Solana devnet
 * (see resolution.ts). The updated state is returned in the response.
 *
 * Resolutions persist to agent/data/server-state.json so they survive a
 * server restart. Delete that file to re-seed from the static export
 * (decisions return to their exported state, e.g. dec-9 pending again).
 *
 * If the frontend has been built (frontend/dist), it is served at / so the
 * whole interactive app runs from this one process. In dev, run the Vite
 * dev server instead — it proxies /api here (see frontend/vite.config.ts).
 */

const PORT = Number(process.env.TAILGUARD_API_PORT ?? 8787);
const here = dirname(fileURLToPath(import.meta.url));
const agentDir = join(here, "..");
const rootDir = join(agentDir, "..");
const DASHBOARD_JSON = join(rootDir, "frontend", "src", "data", "dashboard.json");
const REPLAY_JSON = join(rootDir, "frontend", "src", "data", "replay.json");
const LIVE_JSON = join(rootDir, "frontend", "src", "data", "live.json");
const STATE_FILE = join(agentDir, "data", "server-state.json");
const FRONTEND_DIST = join(rootDir, "frontend", "dist");

function readJson<T>(path: string): T | null {
  if (!existsSync(path)) return null;
  try {
    return JSON.parse(readFileSync(path, "utf8")) as T;
  } catch {
    return null;
  }
}

function asState(raw: Partial<DashboardState> | null): DashboardState | null {
  if (!raw || !Array.isArray(raw.decisions) || !Array.isArray(raw.rules)) {
    return null;
  }
  return { resolutions: [], ...raw } as DashboardState;
}

/**
 * Seed precedence:
 *  1. the persisted server state — unless the static export is newer
 *     (a fresh `npm run export:dashboard` supersedes it);
 *  2. the static export (frontend/src/data/dashboard.json);
 *  3. a fresh run of the export pipeline itself.
 */
async function loadInitialState(): Promise<DashboardState> {
  const persisted = asState(readJson<Partial<DashboardState>>(STATE_FILE));
  const exported = asState(readJson<Partial<DashboardState>>(DASHBOARD_JSON));
  if (persisted && exported) {
    return persisted.generatedAt >= exported.generatedAt ? persisted : exported;
  }
  if (persisted) return persisted;
  if (exported) return exported;
  console.log("No dashboard export found — running the export pipeline to seed…");
  return buildDashboardState();
}

function persist(state: DashboardState): void {
  mkdirSync(dirname(STATE_FILE), { recursive: true });
  writeFileSync(STATE_FILE, JSON.stringify(state, null, 2) + "\n");
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "access-control-allow-origin": "*",
  });
  res.end(text);
}

const MIME: Record<string, string> = {
  ".html": "text/html",
  ".js": "text/javascript",
  ".css": "text/css",
  ".json": "application/json",
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

/** Serve the built frontend (if any) so one process runs the whole app. */
function serveStatic(req: IncomingMessage, res: ServerResponse): boolean {
  if (!existsSync(FRONTEND_DIST)) return false;
  const urlPath = decodeURIComponent((req.url ?? "/").split("?")[0]);
  const rel = urlPath === "/" ? "index.html" : urlPath.replace(/^\/+/, "");
  const filePath = normalize(join(FRONTEND_DIST, rel));
  if (!filePath.startsWith(FRONTEND_DIST) || !existsSync(filePath)) {
    // SPA fallback for client-side routes.
    const index = join(FRONTEND_DIST, "index.html");
    if (!existsSync(index)) return false;
    res.writeHead(200, { "content-type": "text/html" });
    res.end(readFileSync(index));
    return true;
  }
  res.writeHead(200, {
    "content-type": MIME[extname(filePath)] ?? "application/octet-stream",
  });
  res.end(readFileSync(filePath));
  return true;
}

async function main() {
  const state = await loadInitialState();
  const store = new DecisionStore(state);
  const replay = readJson<unknown>(REPLAY_JSON);
  const live = readJson<unknown>(LIVE_JSON);
  const pending = state.decisions.filter(
    (d) => d.status === "awaiting_approval",
  ).length;
  console.log(
    `TailGuard API state loaded: ${state.decisions.length} decisions, ` +
      `${state.resolutions.length} resolutions, ${pending} awaiting approval ` +
      `(exported ${state.generatedAt}).`,
  );

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url ?? "/", `http://localhost:${PORT}`);
      const path = url.pathname;

      if (req.method === "OPTIONS") {
        res.writeHead(204, {
          "access-control-allow-origin": "*",
          "access-control-allow-methods": "GET, POST, OPTIONS",
          "access-control-allow-headers": "content-type",
        });
        res.end();
        return;
      }

      if (req.method === "GET" && path === "/api/state") {
        sendJson(res, 200, { ...store.getState(), replay, live });
        return;
      }

      const resolveMatch = path.match(
        /^\/api\/decisions\/([^/]+)\/(approve|reject)$/,
      );
      if (req.method === "POST" && resolveMatch) {
        const [, id, verb] = resolveMatch;
        const { decision, resolution } = await store.resolve(
          decodeURIComponent(id),
          verb === "approve" ? "approved" : "rejected",
        );
        persist(store.getState());
        console.log(
          `${resolution.id}: decision ${decision.id} ${resolution.resolution} ` +
            `by owner — anchor ${resolution.anchorStatus}` +
            (resolution.anchorTx ? ` tx=${resolution.anchorTx}` : ""),
        );
        sendJson(res, 200, {
          ...store.getState(),
          replay,
          live,
          resolved: { decision, resolution },
        });
        return;
      }

      if (path.startsWith("/api/")) {
        sendJson(res, 404, { error: `no such endpoint: ${req.method} ${path}` });
        return;
      }

      if (req.method === "GET" && serveStatic(req, res)) return;

      sendJson(res, 404, { error: "not found" });
    } catch (err) {
      if (err instanceof ResolutionError) {
        sendJson(res, err.status, { error: err.message });
      } else {
        console.error("request failed:", err);
        sendJson(res, 500, { error: `internal error: ${(err as Error).message}` });
      }
    }
  });

  server.listen(PORT, () => {
    console.log(`TailGuard API listening on http://localhost:${PORT}`);
    console.log(
      existsSync(FRONTEND_DIST)
        ? `Serving the built frontend at http://localhost:${PORT}/`
        : "No frontend build found — API only. Run `npm run dev` in frontend/ (it proxies /api here).",
    );
    console.log("Data by CoinGecko API. Paper actions only — no real funds.");
  });
}

main().catch((err) => {
  console.error("Server failed to start:", err);
  process.exit(1);
});
