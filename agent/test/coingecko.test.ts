import { test } from "node:test";
import assert from "node:assert/strict";
import { CoinGeckoClient } from "../src/coingecko.js";
import type { PricePoint } from "../src/types.js";

const assets = [{ assetId: "solana", symbol: "SOL" }];

const sample: PricePoint[] = [
  {
    assetId: "solana",
    symbol: "SOL",
    priceUsd: 123,
    timestamp: 0,
    source: "demo-sample",
  },
];

test("demo mode falls back to labelled sample data when live fetch fails", async () => {
  const client = new CoinGeckoClient({
    fetchFn: async () => {
      throw new Error("offline");
    },
    sampleLoader: () => sample,
  });
  assert.equal(client.mode, "demo");
  const prices = await client.getPrices(assets);
  assert.equal(prices.length, 1);
  assert.equal(prices[0].source, "demo-sample");
});

test("live mode parses CoinGecko response and sends the key header", async () => {
  let seenHeader: string | null = null;
  let seenUrl = "";
  const client = new CoinGeckoClient({
    apiKey: "TESTKEY",
    fetchFn: async (url, init) => {
      seenUrl = String(url);
      seenHeader = new Headers(init?.headers).get("x-cg-pro-api-key");
      return new Response(
        JSON.stringify({
          solana: { usd: 200, usd_24h_change: 1.5, usd_24h_vol: 999 },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    },
  });
  assert.equal(client.mode, "live");
  const prices = await client.getPrices(assets);
  assert.equal(seenHeader, "TESTKEY");
  assert.match(seenUrl, /pro-api\.coingecko\.com/);
  assert.equal(prices[0].priceUsd, 200);
  assert.equal(prices[0].source, "coingecko-live");
});

test("live mode surfaces errors instead of faking data", async () => {
  const client = new CoinGeckoClient({
    apiKey: "TESTKEY",
    fetchFn: async () => new Response("nope", { status: 500 }),
  });
  await assert.rejects(() => client.getPrices(assets), /HTTP 500/);
});
