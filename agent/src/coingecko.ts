import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { PricePoint } from "./types.js";

/**
 * CoinGecko client.
 *
 * - With COINGECKO_API_KEY set (Analyst plan): uses the Pro API base URL and
 *   the x-cg-pro-api-key header. The key is read from the environment only —
 *   never hard-code it; a leaked key means disqualification.
 * - Without a key: tries the public API once; if that fails (rate limit /
 *   no network), falls back to bundled sample data that is CLEARLY labelled
 *   source: "demo-sample" everywhere it surfaces. Demo mode exists so the
 *   agent loop is testable before Dammy claims the Analyst key on Dec 3.
 *   Dropping the key into the environment switches to live data with zero
 *   code changes.
 */

const PRO_BASE = "https://pro-api.coingecko.com/api/v3";
const PUBLIC_BASE = "https://api.coingecko.com/api/v3";

export interface CoinGeckoClientOptions {
  apiKey?: string;
  /** Injectable for tests. Defaults to global fetch. */
  fetchFn?: typeof fetch;
  /** Injectable sample-data loader for tests. */
  sampleLoader?: () => PricePoint[];
}

interface SampleFile {
  label: string;
  points: PricePoint[];
}

function loadBundledSample(): PricePoint[] {
  const here = dirname(fileURLToPath(import.meta.url));
  const raw = readFileSync(join(here, "..", "sample-data", "prices.json"), "utf8");
  const parsed = JSON.parse(raw) as SampleFile;
  return parsed.points.map((p) => ({ ...p, source: "demo-sample" as const }));
}

export class CoinGeckoClient {
  private apiKey?: string;
  private fetchFn: typeof fetch;
  private sampleLoader: () => PricePoint[];

  constructor(opts: CoinGeckoClientOptions = {}) {
    this.apiKey = opts.apiKey ?? process.env.COINGECKO_API_KEY ?? undefined;
    this.fetchFn = opts.fetchFn ?? fetch;
    this.sampleLoader = opts.sampleLoader ?? loadBundledSample;
  }

  get hasKey(): boolean {
    return !!this.apiKey;
  }

  get mode(): "live" | "demo" {
    return this.apiKey ? "live" : "demo";
  }

  /**
   * Fetch current prices for the given CoinGecko ids.
   * Always resolves: on any live failure in demo mode it returns the labelled
   * sample data instead of throwing, so the loop stays testable offline.
   */
  async getPrices(
    assets: { assetId: string; symbol: string }[],
  ): Promise<PricePoint[]> {
    try {
      return await this.fetchLive(assets);
    } catch (err) {
      if (this.apiKey) throw err; // live mode: surface real errors, never fake data
      console.warn(
        `[coingecko] live fetch unavailable (${(err as Error).message}); ` +
          `falling back to DEMO sample data (labelled).`,
      );
      const now = Date.now();
      return this.sampleLoader()
        .filter((p) => assets.some((a) => a.assetId === p.assetId))
        .map((p) => ({ ...p, timestamp: now }));
    }
  }

  private async fetchLive(
    assets: { assetId: string; symbol: string }[],
  ): Promise<PricePoint[]> {
    const ids = assets.map((a) => a.assetId).join(",");
    const base = this.apiKey ? PRO_BASE : PUBLIC_BASE;
    const url =
      `${base}/simple/price?ids=${encodeURIComponent(ids)}` +
      `&vs_currencies=usd&include_24hr_change=true&include_24hr_vol=true`;
    const headers: Record<string, string> = { accept: "application/json" };
    if (this.apiKey) headers["x-cg-pro-api-key"] = this.apiKey;
    const res = await this.fetchFn(url, { headers });
    if (!res.ok) throw new Error(`CoinGecko HTTP ${res.status}`);
    const body = (await res.json()) as Record<
      string,
      { usd: number; usd_24h_change?: number; usd_24h_vol?: number }
    >;
    const now = Date.now();
    return assets
      .filter((a) => body[a.assetId]?.usd !== undefined)
      .map((a) => ({
        assetId: a.assetId,
        symbol: a.symbol,
        priceUsd: body[a.assetId].usd,
        change24hPct: body[a.assetId].usd_24h_change,
        volume24hUsd: body[a.assetId].usd_24h_vol,
        timestamp: now,
        source: "coingecko-live" as const,
      }));
  }
}
