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
