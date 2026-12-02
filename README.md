# TailGuard

**An AI agent that watches your Solana watchlist on live CoinGecko data, acts only
inside rules you set, explains every decision in plain English, and anchors each
decision on Solana devnet so anyone can verify what it did and why.**

Built for the CoinGecko × Superteam "Long Tail" Hackathon — AI Agents track.
It is AgentPay Guard's pattern — agent + human-set policy + transparent record —
moved from payments to markets.

> Paper actions only. No real trading, no custody, no mainnet. Ever.

## The four features (and nothing else)

1. **Rules you set** — per-asset triggers (price-move %, volatility spike), a paper
   action size, and an auto-act vs. ask-me-first threshold.
2. **Live watch** — the agent polls the CoinGecko API for your Solana-token
   watchlist and detects rule triggers as they happen.
3. **Explainable decision log** — every evaluation becomes a plain-English decision
   record (data seen → rule matched or not → action taken or approval requested).
   Each record is hashed and the hash is written to **Solana devnet** in a Memo
   transaction — a tamper-evident public record, clickable through to Solana Explorer.
4. **Human-in-the-loop** — in-limit triggers auto-record a paper action; anything
   above your threshold waits for your approval. No real funds ever move.

Data by CoinGecko API.

**See a proof on-chain:** this resolution record — a human approving a decision
the agent had held for approval — is anchored on Solana devnet:
https://explorer.solana.com/tx/3BiNkRvdbzFqgnkTcKYHFhHz5wy4GAzeprB2G3M4GRmxwEf8NMJmJwjg4nGGf9S4rbrkwhhPuzKyzDJtkaomqTf3?cluster=devnet
The Memo in that transaction is the hash of the record; recompute it from the
record and it matches — that is the whole verification idea, and every decision
in the log carries the same kind of link.

## Screenshots

Captured from the live dashboard (the same build deployed at
https://frontend-six-iota-b4szx9nss8.vercel.app).

![Dashboard overview with the LIVE snapshot of real CoinGecko prices](docs/screenshots/01-overview-live.png)
*Overview — headline stats (9 decisions logged, 9 of 9 anchored on devnet, 1 waiting for approval) and the LIVE snapshot section: real CoinGecko Pro API prices for SOL, JUP and BONK, with all 108 live decisions anchored on Solana devnet.*

![Decision log with the JUP decision waiting for approval](docs/screenshots/02-decision-log-pending-approval.png)
*The decision log — dec-9 (JUP +5.68%) proposed a $75 paper sell, above the $50 auto-approve limit, so it waits for the human: "Waiting for your approval", with Approve/Reject controls and its devnet anchor link.*

![Historical replay of the 20–21 Nov 2026 SOL crash day](docs/screenshots/03-replay.png)
*The replay section — real historical CoinGecko prices for the 20–21 Nov 2026 SOL crash day run through the same rules: 75 decisions, 3 rule firings, 75 of 75 anchored on devnet, every record marked REPLAY inside its own hash.*

## How CoinGecko API is used

CoinGecko data is the agent's only market-data source, and it drives every
decision the engine makes. The DecisionEngine keeps a rolling price history
per asset; every incoming price point is evaluated against the guard rules
(price-move % over a window, or price range for the volatility rule), and
each evaluation produces a decision record whose `dataSeen` — current price,
window-start price, move %, range % and data source — is part of the record
that gets hashed and anchored.

There are three data paths, all in `agent/src/`:

- **Polling worker and demo client (`coingecko.ts`)** — `CoinGeckoClient`
  reads the key from the `COINGECKO_API_KEY` environment variable only
  (copy `.env.example` to `.env`; the key is never hard-coded or committed).
  With a key it calls the Pro API (`https://pro-api.coingecko.com/api/v3`,
  `x-cg-pro-api-key` header); the endpoint used is
  `GET /simple/price?ids=…&vs_currencies=usd&include_24hr_change=true&include_24hr_vol=true`.
  In live mode a failed fetch surfaces as an error — data is never faked.
  Without a key it tries the public API once and otherwise falls back to
  bundled sample data labelled `source: "demo-sample"` everywhere it
  surfaces, so the loop stays testable offline.
- **LIVE pass (`live.ts`, `npm run live`)** — a snapshot of what TailGuard
  does with real prices right now. **The agent process never holds the API
  key:** every call goes through the `custom.coingecko` connector helper
  (`~/workspace/custom-connectors/custom.coingecko/bin/coingecko.py`), which
  carries only a credential surrogate; the real Analyst-plan key is swapped
  in on egress to `pro-api.coingecko.com` and is never read, printed, logged
  or written by the agent. Endpoints used: `GET /simple/price` for the
  current watchlist snapshot, and `GET /coins/{id}/market_chart/range` per
  asset for the last ~3 hours of history — 5-minute granularity (the Pro API
  granularity for a 3-hour range), 36 points per asset. The series runs
  through the same engine and rules at the prices' real timestamps; every
  record is marked as a live record *inside the record itself* (so the
  anchored hash binds the marking), anchored on devnet, and exported to the
  dashboard's LIVE section. The latest pass evaluated 108 decisions over the
  3-hour window — the market was calm, no rule fired, and all 108 records
  were anchored, honestly reported as 0 triggers.
- **Historical replay (`replay.ts`, `npm run replay`)** — real historical
  prices from the CoinGecko public API (no key),
  `GET /coins/{id}/market_chart/range` for 20 Nov 2026 07:00 UTC → 21 Nov
  2026 07:00 UTC, the SOL crash day ($72.82 open, $65.35 low, −10.3%
  peak-to-trough). The public API serves historical ranges at hourly
  granularity, and the replay says so. The raw API responses are cached
  verbatim in `agent/replay-data/` so the run is reproducible. 75 decisions
  (25 hourly points × 3 assets), 3 triggered, all 75 anchored; every record
  is marked REPLAY inside the record itself.

Attribution: "Data by CoinGecko API" appears in this README, in the worker's
startup output, and on the dashboard next to the data ("Live data by
CoinGecko API", "Replay — historical data by CoinGecko API").

## How Solana is used

Solana devnet is TailGuard's tamper-evident record book. No Anchor program,
no mainnet, no real funds — the Memo program only.

- **Anchoring (`anchor.ts`)** — every decision record and every human
  resolution record is hashed with SHA-256 over a canonical JSON form of the
  record (`hashRecord` in `engine.ts`): object keys are recursively sorted
  at every depth and the hash/anchor fields are excluded, so the hash covers
  the *full* record — including the price data in `dataSeen` and the LIVE /
  REPLAY marking. The hash is written to Solana devnet in a Memo-program
  transaction whose memo text is `TG1:<recordId>:<hash>`. Confirmation is by
  HTTP polling of `getSignatureStatuses` (no WebSocket). A failed anchor
  never aborts a run: the record is marked `blocked` or `unconfirmed` with
  the reason, per record.
- **The signer** — a locally generated devnet keypair (public address
  `E23tsBJddLodGzRfLQPHQtpsA4aNGEf9TejEBbb4ibfm`), stored in
  `.keys/devnet.json`, which is gitignored and never committed. It holds
  devnet SOL only (funded with 2.5 SOL via the web faucet) and pays the
  5,000-lamport fee per anchor transaction. It is the project's own keypair
  — TailGuard never holds user keys or user funds.
- **Resolutions (`resolution.ts`)** — when a decision is waiting for
  approval, the owner's approve/reject creates a separate ResolutionRecord
  (who acted, what they decided, when, and the decision it refers to) that
  is hashed and anchored through exactly the same scheme. The original
  decision's hash and anchor are never touched: the decision anchor proves
  what the record said at decision time; the resolution anchor proves what
  the human then did. Approving records the proposed paper action as
  executed (paper only — no real funds moved); rejecting records explicitly
  that the action was declined and no action was taken.
- **Verification** — anyone can check any record: recompute the SHA-256 of
  the record's canonical form and compare it with the memo of its devnet
  transaction. Every decision in the dashboard carries a "Verify on Solana"
  link to its transaction on Solana Explorer (devnet cluster), and the
  resolution proof link above shows the same thing for a human approval.

## Layout

```
tailguard/
  agent/      Node/TypeScript agent worker — the gate-critical loop
    src/
      types.ts       Shared types (rules, price points, decision records)
      rules.ts       Rule model + validation
      coingecko.ts   CoinGecko client (live with key, labelled demo mode without)
      engine.ts      Decision engine — evaluates prices against rules
      anchor.ts      Solana devnet Memo anchoring
      scenario.ts    The scripted demo scenario + dashboard-state builder
      resolution.ts  Human resolutions: approve/reject a pending decision,
                     recorded + anchored like any other record
      server.ts      Local API server — serves the dashboard state and the
                     approve/reject endpoints (makes the dashboard live)
      demo.ts        Scripted end-to-end run of the whole loop
      replay.ts      Historical replay — real CoinGecko history through the loop
      replay-core.ts Pure replay helpers (feed building, record marking)
      index.ts       Polling worker entry point
    sample-data/     Cached sample prices (clearly labelled DEMO data)
    replay-data/     Verbatim CoinGecko API responses for the replay window
    data/            Runtime server state (resolutions persist here; gitignored)
    test/            Unit tests (node:test)
  frontend/   React/TypeScript (Vite) — watchlist, rules, decision log UI
  docs/       Screenshots used in this README
  .keys/      Local devnet keypair — GITIGNORED, never commit
```

## Quick start

```bash
# Agent worker
cd agent
npm install
npm test            # unit tests
npm run demo        # scripted end-to-end loop: prices → decisions → devnet anchors
npm run replay      # historical replay: real CoinGecko prices for the volatile
                    # 24h of 20–21 Nov 2026 through the same loop, every record
                    # marked as a replay, anchored, exported to the dashboard

# With a CoinGecko key (free Analyst plan for hackathon builders):
cp ../.env.example ../.env   # put COINGECKO_API_KEY in ../.env
npm run start       # live polling worker

# Devnet signer funding (needed for anchoring):
npm run keygen      # creates .keys/devnet.json + prints the signer address
# The RPC faucet is CLOSED on devnet (HTTP 410) — `solana airdrop` will fail.
# Fund the printed address at https://faucet.solana.com (select Devnet), then
# re-run `npm run demo` and every decision will anchor on-chain.

# Frontend
cd ../frontend
npm install
npm run dev
```

### Interactive dashboard (live approvals)

The static export is a read-only snapshot. To approve/reject the pending
decision for real, run the API server — it holds the dashboard state,
records your decision as its own hashed record, and anchors it on devnet:

```bash
cd agent
npm run server        # API + state on http://localhost:8787
                      # (also serves the built frontend, if frontend/dist exists)

cd ../frontend
npm run build         # one-time: build the frontend the server will serve
# then open http://localhost:8787 — or run `npm run dev` and open the Vite
# URL instead (the dev server proxies /api to :8787).
```

Approvals persist in `agent/data/server-state.json`. Delete that file and
restart the server to re-seed from the static export (the pending decision
returns to awaiting approval).

## Hard dates

- **Tue 8 Dec 2026 — KILL GATE:** the loop (market trigger → rule decision →
  plain-English log entry → Solana devnet anchor) must work end-to-end or the
  project is abandoned.
- **Tue 15 Dec 2026, 23:59 UTC — submission deadline** (Superteam Earn: public
  GitHub repo + demo video ≤ 3 min).

## Safety rules

- No real-money trading or custody. Paper actions only.
- Solana **devnet** only. Memo program only — no Anchor/Rust.
- Never commit an API key or keypair. A leaked CoinGecko key = disqualification.
