import { useEffect, useState } from "react";
import "./App.css";
import rawData from "./data/dashboard.json";
import rawReplay from "./data/replay.json";
import rawLive from "./data/live.json";

// TailGuard dashboard — renders the agent's REAL decision records: every
// record below was produced by the decision engine and anchored on Solana
// devnet, and each "Verify on Solana" link opens the actual Memo
// transaction carrying that record's hash. The main decision log runs on
// labelled DEMO sample data; real CoinGecko prices appear in the LIVE
// snapshot section. Paper actions only — no real funds, ever. Every data
// screen carries the required attribution: Data by CoinGecko API.
//
// Two modes:
//  - LIVE (agent API server reachable at /api/state): state comes from the
//    server and the Approve/Reject buttons are REAL — they POST to the
//    server, which records a resolution record and anchors it on devnet.
//  - STATIC (no server — e.g. the shareable snapshot): the bundled export
//    is shown read-only and the buttons are honestly labelled view-only.
//
// The LIVE section renders a separate export (`npm run live` in the
// agent package): real current CoinGecko Pro API prices and the last
// ~3 hours of history, fetched through the custom.coingecko connector
// (the agent never holds the API key), run through the same engine and
// anchored the same way. Every live record is marked as live inside its
// own hashed contents, so it can never be confused with the demo log or
// the replay.
//
// The replay section renders a SEPARATE export (`npm run replay` in the
// agent package): real historical CoinGecko prices from one volatile 24h
// window, run through the same engine and anchored the same way, with every
// record marked as a replay inside its own hashed contents. Replay records
// are history — they are never resolvable.

type RuleType = "price_move_pct" | "volatility_spike";

interface GuardRule {
  id: string;
  assetId: string;
  type: RuleType;
  windowMinutes: number;
  thresholdPct: number;
  actionUsd: number;
  autoApproveLimitUsd: number;
  enabled: boolean;
}

interface PaperAction {
  kind: "paper_buy" | "paper_sell" | "alert";
  assetId: string;
  usd: number;
}

interface ReplayMarking {
  kind: string;
  windowStartUtc: string;
  windowEndUtc: string;
  dataSource: string;
}

interface LiveMarking {
  kind: string;
  fetchedAtUtc: string;
  windowStartUtc: string;
  windowEndUtc: string;
  dataSource: string;
}

type DecisionStatus =
  | "no_trigger"
  | "auto_acted"
  | "awaiting_approval"
  | "approved"
  | "rejected";

interface DecisionRecord {
  id: string;
  timestamp: number;
  assetId: string;
  symbol: string;
  ruleId: string;
  triggered: boolean;
  status: DecisionStatus;
  dataSeen: {
    currentPriceUsd: number;
    windowStartPriceUsd: number | null;
    movePct: number | null;
    rangePct: number | null;
    source: "coingecko-live" | "coingecko-history" | "demo-sample";
  };
  explanation: string;
  action: PaperAction | null;
  replay?: ReplayMarking;
  live?: LiveMarking;
  hash?: string;
  anchorTx?: string;
  anchorStatus?: "anchored" | "blocked" | "unconfirmed" | "skipped";
}

/** A human's approve/reject of a pending decision — its own anchored record. */
interface ResolutionRecord {
  id: string;
  kind: "decision_resolution";
  decisionId: string;
  resolution: "approved" | "rejected";
  actor: "owner";
  timestamp: number;
  assetId: string;
  symbol: string;
  paperAction: PaperAction | null;
  explanation: string;
  hash?: string;
  anchorTx?: string;
  anchorStatus?: "anchored" | "blocked" | "unconfirmed" | "skipped";
}

interface WatchlistEntry {
  assetId: string;
  symbol: string;
  name: string;
  priceText: string;
  statText: string;
  source: string;
}

interface DashboardData {
  generatedAt: string;
  network: string;
  dataMode: string;
  dataNote: string;
  watchlist: WatchlistEntry[];
  rules: GuardRule[];
  decisions: DecisionRecord[];
  resolutions: ResolutionRecord[];
}

const staticData: DashboardData = {
  resolutions: [],
  ...(rawData as unknown as Omit<DashboardData, "resolutions">),
};

interface ReplayAsset {
  assetId: string;
  symbol: string;
  name: string;
  points: number;
  openText: string;
  highText: string;
  lowText: string;
  closeText: string;
  netText: string;
  maxStepText: string;
}

interface ReplayData {
  generatedAt: string;
  network: string;
  kind: string;
  window: { startUtc: string; endUtc: string; label: string };
  dataSource: {
    provider: string;
    endpoints: string[];
    granularity: string;
    fetchedAt: string;
    attribution: string;
  };
  assets: ReplayAsset[];
  notes: string[];
  decisions: DecisionRecord[];
}

const staticReplay = rawReplay as unknown as ReplayData;

interface LiveData {
  generatedAt: string;
  network: string;
  kind: string;
  fetchedAt: string;
  window: { startUtc: string; endUtc: string; label: string };
  dataSource: {
    provider: string;
    endpoints: string[];
    granularity: string;
    fetchedAt: string;
    attribution: string;
  };
  notes: string[];
  watchlist: WatchlistEntry[];
  decisions: DecisionRecord[];
}

const staticLive = rawLive as unknown as LiveData;

type DisplayStatus = DecisionStatus | "alert";

function displayStatus(r: DecisionRecord): DisplayStatus {
  return r.action?.kind === "alert" && r.status === "auto_acted"
    ? "alert"
    : r.status;
}

const STATUS_LABEL: Record<DisplayStatus, string> = {
  no_trigger: "No trigger",
  auto_acted: "Auto-recorded · paper",
  alert: "Alert raised",
  awaiting_approval: "Waiting for your approval",
  approved: "Approved by you · paper action recorded",
  rejected: "Rejected by you · no action taken",
};

function fmtPrice(n: number): string {
  return n >= 1 ? n.toFixed(2) : n.toFixed(6);
}

function fmtPct(n: number): string {
  return `${n >= 0 ? "+" : ""}${n.toFixed(2)}%`;
}

function fmtTime(ts: number): string {
  return new Date(ts).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });
}

function shortHash(hash: string): string {
  return `${hash.slice(0, 10)}…${hash.slice(-6)}`;
}

function explorerUrl(signature: string): string {
  return `https://explorer.solana.com/tx/${signature}?cluster=devnet`;
}

function ruleText(rule: GuardRule, symbol: string): string {
  if (rule.type === "volatility_spike") {
    return (
      `If ${symbol} swings across a range of ${rule.thresholdPct}% or more ` +
      `within ${rule.windowMinutes} minutes, raise an alert. Alerts never ` +
      `place a paper action.`
    );
  }
  return (
    `If ${symbol} moves ${rule.thresholdPct}% or more within ` +
    `${rule.windowMinutes} minutes, record a paper action of ` +
    `$${rule.actionUsd}. Actions up to $${rule.autoApproveLimitUsd} are ` +
    `recorded automatically — anything larger waits for your approval.`
  );
}

function actionText(action: PaperAction): string {
  if (action.kind === "alert") return "Alert only — no paper action";
  const kind = action.kind === "paper_buy" ? "Paper buy" : "Paper sell";
  return `${kind} · $${action.usd}`;
}

interface DecisionCardProps {
  record: DecisionRecord;
  resolution?: ResolutionRecord;
  /** True only in live mode for main-log decisions: buttons really resolve. */
  canResolve: boolean;
  busy: boolean;
  error: string | null;
  onResolve: (id: string, verb: "approve" | "reject") => void;
}

function DecisionCard({
  record,
  resolution,
  canResolve,
  busy,
  error,
  onResolve,
}: DecisionCardProps) {
  const status = displayStatus(record);
  const seen = record.dataSeen;
  const metric =
    seen.movePct !== null
      ? `move ${fmtPct(seen.movePct)}`
      : seen.rangePct !== null
        ? `range ${seen.rangePct.toFixed(2)}%`
        : "first price in window";

  return (
    <article className={`decision ${status}`}>
      <header>
        <span className="decision-id">
          <code>{record.id}</code>
          <strong>{record.symbol}</strong>
          <span className="muted">{fmtTime(record.timestamp)}</span>
          {record.replay && <span className="chip replay-chip">REPLAY</span>}
          {record.live && <span className="chip live-chip">LIVE</span>}
        </span>
        <span className="badge">{STATUS_LABEL[status]}</span>
      </header>

      <p className="explanation">{record.explanation}</p>

      <dl className="seen">
        <div>
          <dt>Price seen</dt>
          <dd>${fmtPrice(seen.currentPriceUsd)}</dd>
        </div>
        <div>
          <dt>Window</dt>
          <dd>{metric}</dd>
        </div>
        {record.action && (
          <div>
            <dt>Action</dt>
            <dd>{actionText(record.action)}</dd>
          </div>
        )}
        <div>
          <dt>Rule</dt>
          <dd>
            <code>{record.ruleId}</code>
          </dd>
        </div>
      </dl>

      {status === "awaiting_approval" &&
        (canResolve ? (
          <div className="approval">
            <div className="actions">
              <button
                type="button"
                disabled={busy}
                onClick={() => onResolve(record.id, "approve")}
              >
                {busy ? "Recording…" : "Approve paper action"}
              </button>
              <button
                type="button"
                className="ghost"
                disabled={busy}
                onClick={() => onResolve(record.id, "reject")}
              >
                Reject
              </button>
            </div>
            <p className="demo-caption">
              {busy
                ? "Writing your decision to Solana devnet…"
                : "Your call is recorded as its own record and anchored on Solana devnet — the same tamper-evident trail as the agent's decisions."}
            </p>
            {error && <p className="notice error">{error}</p>}
          </div>
        ) : (
          <div className="approval">
            <div className="actions">
              <button type="button" disabled>
                Approve paper action
              </button>
              <button type="button" className="ghost" disabled>
                Reject
              </button>
            </div>
            <p className="demo-caption">
              View-only snapshot: these buttons are disabled here. To approve
              or reject for real, run the agent server (
              <code>npm run server</code> in <code>agent/</code>) and open the
              dashboard through it.
            </p>
          </div>
        ))}

      {resolution && (
        <div className={`resolution ${resolution.resolution}`}>
          <p className="explanation">{resolution.explanation}</p>
          <div className="anchor-row resolution-row">
            <span className="muted">
              <code>{resolution.id}</code> · {fmtTime(resolution.timestamp)} ·
              by {resolution.actor}
            </span>
            {resolution.anchorTx ? (
              <>
                <span className="hash" title={resolution.hash}>
                  Hash {resolution.hash ? shortHash(resolution.hash) : "—"}
                </span>
                <span className="anchor-state">
                  {resolution.anchorStatus === "anchored"
                    ? "Anchored on Solana devnet"
                    : `Anchor ${resolution.anchorStatus ?? "pending"}`}
                </span>
                <a
                  className="verify"
                  href={explorerUrl(resolution.anchorTx)}
                  target="_blank"
                  rel="noreferrer"
                >
                  Verify on Solana ↗
                </a>
              </>
            ) : (
              <span className="anchor-state">Not anchored</span>
            )}
          </div>
        </div>
      )}

      <footer className="anchor-row">
        {record.anchorTx ? (
          <>
            <span className="hash" title={record.hash}>
              Hash {record.hash ? shortHash(record.hash) : "—"}
            </span>
            <span className="anchor-state">
              {record.anchorStatus === "anchored"
                ? "Anchored on Solana devnet"
                : `Anchor ${record.anchorStatus ?? "pending"}`}
            </span>
            <a
              className="verify"
              href={explorerUrl(record.anchorTx)}
              target="_blank"
              rel="noreferrer"
            >
              Verify on Solana ↗
            </a>
          </>
        ) : (
          <span className="anchor-state">Not anchored</span>
        )}
      </footer>
    </article>
  );
}

function LiveSection({ liveSnap }: { liveSnap: LiveData }) {
  const decisions = [...liveSnap.decisions].reverse(); // newest first
  const triggered = liveSnap.decisions.filter((d) => d.triggered).length;
  const anchored = liveSnap.decisions.filter(
    (d) => d.anchorStatus === "anchored",
  ).length;
  const fetchedLocal = new Date(liveSnap.fetchedAt).toLocaleString([], {
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

  return (
    <section className="live-section">
      <div className="section-head">
        <h2>Live snapshot — real CoinGecko prices</h2>
        <span className="chip live-chip">LIVE</span>
      </div>
      <p className="muted intro">
        Real prices fetched from the CoinGecko Pro API on{" "}
        <strong>
          {fetchedLocal} ({liveSnap.fetchedAt.slice(0, 16).replace("T", " ")}{" "}
          UTC)
        </strong>{" "}
        through the custom.coingecko connector — the agent never holds the
        API key. The last ~3 hours of prices ({liveSnap.dataSource.granularity})
        were run through the same rules at their real timestamps. Every
        record is marked LIVE inside the record itself, so its on-chain hash
        proves it was live data and can never be passed off as demo or
        replay. {liveSnap.decisions.length} decisions evaluated, {triggered}{" "}
        rule firings, {anchored} of {liveSnap.decisions.length} anchored on
        Solana devnet.
      </p>

      <div className="cards">
        {liveSnap.watchlist.map((a) => (
          <article key={a.assetId} className="card">
            <strong>
              {a.symbol} <span className="muted">{a.name}</span>
            </strong>
            <div className="price">{a.priceText}</div>
            <div className="muted">{a.statText}</div>
          </article>
        ))}
      </div>

      {liveSnap.notes.map((note) => (
        <p key={note.slice(0, 24)} className="live-note">
          {note}
        </p>
      ))}

      <div className="decisions">
        {decisions.map((d) => (
          <DecisionCard
            key={d.id}
            record={d}
            canResolve={false}
            busy={false}
            error={null}
            onResolve={() => {}}
          />
        ))}
      </div>
      <p className="attribution">{liveSnap.dataSource.attribution}</p>
    </section>
  );
}

function ReplaySection({ replay }: { replay: ReplayData }) {
  const decisions = [...replay.decisions].reverse(); // newest first
  const triggered = replay.decisions.filter((d) => d.triggered).length;
  const anchored = replay.decisions.filter(
    (d) => d.anchorStatus === "anchored",
  ).length;

  return (
    <section className="replay-section">
      <div className="section-head">
        <h2>Replay — what TailGuard would have done in a real crash</h2>
        <span className="chip replay-chip">REPLAY</span>
      </div>
      <p className="muted intro">
        This is a separate, historical run — not the live log above. Real
        CoinGecko prices from <strong>{replay.window.label}</strong> were fed
        through the same rules at their real timestamps. Every record is
        marked as a replay inside the record itself, so its on-chain hash
        proves it was a replay and can never be passed off as a live
        decision. {replay.decisions.length} decisions, {triggered} rule
        firings, {anchored} of {replay.decisions.length} anchored on Solana
        devnet.
      </p>

      <div className="cards">
        {replay.assets.map((a) => (
          <article key={a.assetId} className="card">
            <strong>
              {a.symbol} <span className="muted">{a.name}</span>
            </strong>
            <div className="price">{a.closeText}</div>
            <div className="muted">
              Open {a.openText} · High {a.highText} · Low {a.lowText}
              <br />
              Net {a.netText} · sharpest hour {a.maxStepText} · {a.points}{" "}
              hourly prices
            </div>
          </article>
        ))}
      </div>

      {replay.notes.map((note) => (
        <p key={note.slice(0, 24)} className="replay-note">
          {note}
        </p>
      ))}

      <div className="decisions">
        {decisions.map((d) => (
          <DecisionCard
            key={d.id}
            record={d}
            canResolve={false}
            busy={false}
            error={null}
            onResolve={() => {}}
          />
        ))}
      </div>
      <p className="attribution">{replay.dataSource.attribution}</p>
    </section>
  );
}

interface ApiState extends DashboardData {
  replay?: ReplayData | null;
  live?: LiveData | null;
}

function isApiState(json: unknown): json is ApiState {
  if (!json || typeof json !== "object") return false;
  const j = json as Record<string, unknown>;
  return Array.isArray(j.decisions) && Array.isArray(j.rules);
}

export default function App() {
  const [data, setData] = useState<DashboardData>(staticData);
  const [replay, setReplay] = useState<ReplayData>(staticReplay);
  const [liveSnap, setLiveSnap] = useState<LiveData>(staticLive);
  const [live, setLive] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [actionError, setActionError] = useState<{
    id: string;
    message: string;
  } | null>(null);

  // Try the agent API server; if it answers with a valid state, the
  // dashboard goes live and approvals become real. Otherwise the bundled
  // static export stays, read-only.
  useEffect(() => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    fetch("/api/state", { signal: controller.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error("no api"))))
      .then((json: unknown) => {
        if (!isApiState(json)) return;
        const {
          replay: apiReplay,
          live: apiLive,
          resolutions = [],
          ...state
        } = json;
        setData({ ...state, resolutions });
        if (apiReplay) setReplay(apiReplay);
        if (apiLive) setLiveSnap(apiLive);
        setLive(true);
      })
      .catch(() => {
        /* static snapshot mode — nothing to do */
      })
      .finally(() => clearTimeout(timer));
    return () => {
      controller.abort();
      clearTimeout(timer);
    };
  }, []);

  const resolve = async (id: string, verb: "approve" | "reject") => {
    setBusyId(id);
    setActionError(null);
    try {
      const r = await fetch(`/api/decisions/${id}/${verb}`, {
        method: "POST",
      });
      const json: unknown = await r.json().catch(() => null);
      if (!r.ok) {
        const message =
          isApiState(json) || !json
            ? `The agent server refused (HTTP ${r.status}).`
            : ((json as { error?: string }).error ??
              `The agent server refused (HTTP ${r.status}).`);
        setActionError({ id, message });
        return;
      }
      if (isApiState(json)) {
        const {
          replay: apiReplay,
          live: apiLive,
          resolutions = [],
          ...state
        } = json;
        setData({ ...state, resolutions });
        if (apiReplay) setReplay(apiReplay);
        if (apiLive) setLiveSnap(apiLive);
      }
    } catch {
      setActionError({
        id,
        message:
          "Could not reach the agent server — is `npm run server` still running in agent/?",
      });
    } finally {
      setBusyId(null);
    }
  };

  const decisions = [...data.decisions].reverse(); // newest first
  const anchored = data.decisions.filter(
    (d) => d.anchorStatus === "anchored",
  ).length;
  const pending = data.decisions.filter(
    (d) => d.status === "awaiting_approval",
  ).length;
  const resolutionByDecision = new Map(
    data.resolutions.map((r) => [r.decisionId, r]),
  );
  const symbolByAsset = new Map(
    data.watchlist.map((w) => [w.assetId, w.symbol]),
  );

  return (
    <main className="page">
      <header className="top">
        <div className="brand">
          <span className="brand-mark" aria-hidden="true">
            ⛨
          </span>
          <h1>TailGuard</h1>
        </div>
        <p className="tagline">
          An AI agent that watches your Solana watchlist, acts only inside
          rules you set, explains every decision in plain English, and anchors
          each decision on Solana devnet — so anyone can verify what it did
          and why.
        </p>
        <p className="demo-note">
          <strong>Please note:</strong> {data.dataNote} Paper actions only;
          no real funds ever move.
        </p>
        <div className="summary-strip">
          <div>
            <strong>{data.decisions.length}</strong>
            <span>decisions logged</span>
          </div>
          <div>
            <strong>
              {anchored} of {data.decisions.length}
            </strong>
            <span>anchored on devnet</span>
          </div>
          <div>
            <strong>{pending}</strong>
            <span>waiting for approval</span>
          </div>
          <div>
            <strong className="capitalize">{data.network}</strong>
            <span>Solana network</span>
          </div>
        </div>
      </header>

      <LiveSection liveSnap={liveSnap} />

      <section>
        <div className="section-head">
          <h2>Watchlist</h2>
          <span className="chip">DEMO sample data</span>
        </div>
        <div className="cards">
          {data.watchlist.map((a) => (
            <article key={a.assetId} className="card">
              <strong>
                {a.symbol} <span className="muted">{a.name}</span>
              </strong>
              <div className="price">{a.priceText}</div>
              <div className="muted">{a.statText}</div>
            </article>
          ))}
        </div>
        <p className="attribution">Data by CoinGecko API</p>
      </section>

      <section>
        <h2>Your guard rules</h2>
        <ul className="rules">
          {data.rules.map((r) => (
            <li key={r.id}>
              <code>{r.id}</code>
              <span>{ruleText(r, symbolByAsset.get(r.assetId) ?? r.assetId)}</span>
            </li>
          ))}
        </ul>
      </section>

      <section>
        <h2>Decision log</h2>
        <p className="muted intro">
          Every evaluation the agent makes — including the ones where it
          decides to do nothing. Each record is hashed (SHA-256) and the hash
          is written to Solana devnet in a Memo transaction, making the log
          tamper-evident: change any word of a record and its hash no longer
          matches the one on-chain.
        </p>
        <div className="decisions">
          {decisions.map((d) => (
            <DecisionCard
              key={d.id}
              record={d}
              resolution={resolutionByDecision.get(d.id)}
              canResolve={live}
              busy={busyId === d.id}
              error={actionError?.id === d.id ? actionError.message : null}
              onResolve={resolve}
            />
          ))}
        </div>
        <p className="attribution">Data by CoinGecko API</p>
      </section>

      <ReplaySection replay={replay} />

      <footer className="bottom">
        <p>
          TailGuard is paper-only: it never trades, never holds keys to real
          funds, and anchors on Solana <strong>devnet</strong> only. Records
          exported {fmtTime(Date.parse(data.generatedAt))} from the agent's
          verified demo run.{" "}
          {live
            ? "Connected to the local agent server — approvals are live and are anchored on devnet."
            : "Showing the static snapshot — read-only. Run the agent server for live approvals."}
        </p>
        <p className="attribution">Data by CoinGecko API</p>
      </footer>
    </main>
  );
}
