import { useEffect, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/idt/api";
import type { BacktestOptions, BacktestResult, BacktestSaved } from "@/lib/idt/types";
import { dateShort, num, pct, rupees, signedRupees, time, tone } from "@/lib/idt/format";
import { EquityChart } from "../charts/EquityChart";
import { Badge, Card, ErrorBox, Loading, PageHead, Seg, SourceBadge, Spinner, Stat } from "../ui";

interface Form {
  symbols: string;
  kind: "auto" | "equity" | "future";
  lot: string;
  setup: string;
  sides: "both" | "long" | "short";
  bar: number;
  from: string;
  to: string;
  stopKind: string;
  stopVal: string;
  targetKind: "R" | "pct";
  targetVal: string;
  capital: string;
  maxLoss: string;
  dailyCap: string;
  costs: boolean;
  slippage: string;
  orMinutes: string;
  expiry: string;
  squareoff: string;
}

const STOP_LABELS: Record<string, string> = {
  "or-mid": "Middle of the opening range", "or-low": "Far side of the opening range", pct: "A set % from the entry", atr: "A multiple of the average bar range (ATR)",
};

function daysBefore(day: string, n: number): string {
  const d = new Date(`${day}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - n);
  return d.toISOString().slice(0, 10);
}

function download(name: string, text: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

const fileName = (r: BacktestResult, ext: string) => `backtest-${r.config.symbol}-${r.config.setup}-${r.period.first_session}-to-${r.period.last_session}.${ext}`.replace(/[^\w.-]/g, "_");

function tradesCsv(r: BacktestResult): string {
  const head = ["date", "side", "entry_time", "entry_price", "stop", "target", "exit_time", "exit_price", "result", "quantity", "gross_pnl", "charges", "net_pnl", "r_multiple", "account_value"];
  const rows = r.trades.map((t) => [t.day, t.side, t.entry_time, t.entry, t.stop, t.target, t.exit_time, t.exit, t.result, t.quantity, t.gross, t.charges, t.net, t.r, t.equity]);
  return [head, ...rows].map((row) => row.join(",")).join("\n");
}

function body(f: Form, symbol: string, single: boolean) {
  return {
    symbol, ...(f.kind !== "auto" ? { kind: f.kind } : {}), setup: f.setup, sides: f.sides, bar_minutes: f.bar, from: f.from, to: f.to,
    stop_rule: f.stopKind === "pct" || f.stopKind === "atr" ? `${f.stopKind}:${f.stopVal}` : f.stopKind,
    target_rule: f.targetKind === "R" ? `${f.targetVal}R` : `pct:${f.targetVal}`,
    capital: Number(f.capital), max_loss_per_trade: Number(f.maxLoss), daily_loss_cap: Number(f.dailyCap),
    or_minutes: Number(f.orMinutes), entry_expiry: f.expiry, squareoff: f.squareoff,
    ...(single && f.lot ? { lot_size: Number(f.lot) } : {}), costs: f.costs, slippage_pct: Number(f.slippage) || 0,
  };
}

function ResultView({ r }: { r: BacktestResult }) {
  const s = r.summary;
  const c = r.config;
  return (
    <Card title={r.name} right={<span className="row" style={{ gap: 6 }}><SourceBadge source={r.source} />
      <button className="btn btn-sm" onClick={() => download(fileName(r, "csv"), tradesCsv(r), "text/csv")} disabled={!r.trades.length}>Export trades (CSV)</button>
      <button className="btn btn-sm" onClick={() => download(fileName(r, "json"), JSON.stringify(r, null, 2), "application/json")}>Export everything (JSON)</button></span>}>
      <p className="small text-2" style={{ marginTop: 0 }}>
        Tested {r.period.sessions} sessions, {r.period.first_session} to {r.period.last_session}, on {c.bar_minutes}-minute bars · {c.kind === "future" ? `future, lot ${c.lot_size}` : "shares"} ·
        {" "}stop {c.stop_rule}, target {c.target_rule}, {c.sides === "both" ? "long and short" : `${c.sides} only`} · capital {rupees(c.capital)}, max loss {rupees(c.max_loss_per_trade)} a trade ·
        {" "}{c.costs ? "charges included" : "charges off"}{c.slippage_pct ? `, slippage ${c.slippage_pct}%` : ""}
      </p>
      <div className="stats" style={{ marginBottom: 16 }}>
        <Stat k="Net profit / loss" v={signedRupees(s.net_pnl)} tone={tone(s.net_pnl)} hint={pct(s.net_pct)} />
        <Stat k="Trades" v={s.trades} hint={`${s.targets} target · ${s.stops} stop · ${s.squareoffs} square-off`} />
        <Stat k="Win rate" v={s.win_rate === null ? "—" : `${s.win_rate}%`} hint={`${s.wins} won, ${s.losses} lost`} />
        <Stat k="Average win" v={rupees(s.avg_win)} tone="up" />
        <Stat k="Average loss" v={rupees(s.avg_loss)} tone="down" />
        <Stat k="Profit factor" v={s.profit_factor === null ? "—" : num(s.profit_factor)} hint="wins ÷ losses" />
        <Stat k="Expectancy" v={signedRupees(s.expectancy)} tone={tone(s.expectancy)} hint="average per trade" />
        <Stat k="Max drawdown" v={rupees(s.max_drawdown)} tone="down" hint={pct(-s.max_drawdown_pct)} />
        <Stat k="Charges paid" v={rupees(s.charges)} hint={`before charges ${signedRupees(s.gross_pnl)}`} />
        <Stat k="Final account value" v={rupees(s.final_equity)} hint={`holding instead: ${pct(s.buy_hold_pct)}`} />
      </div>
      {r.trades.length > 0 ? <EquityChart points={r.equity} capital={c.capital} />
        : <div className="banner warn"><div><div className="banner-title" style={{ fontSize: 15 }}>No trades in this period</div>
          <div className="small text-2">{s.no_trigger} sessions had no entry signal{s.other_side ? `, ${s.other_side} signalled the other direction` : ""}{s.skipped ? `, ${s.skipped} were skipped (see below)` : ""}.</div></div></div>}
      {r.trades.length > 0 && (
        <div className="table-wrap" style={{ marginTop: 16 }}>
          <table className="table">
            <thead><tr><th>Date</th><th>Side</th><th>Entry</th><th>Exit</th><th>Result</th><th>Qty</th><th>Before charges</th><th>Charges</th><th>Net P/L</th><th>Account</th></tr></thead>
            <tbody>
              {r.trades.map((t) => (
                <tr key={t.day}>
                  <td>{t.day}</td>
                  <td><Badge tone={t.side === "long" ? "up" : "down"}>{t.side}</Badge></td>
                  <td>{time(t.entry_time)} · {num(t.entry)}</td>
                  <td>{time(t.exit_time)} · {num(t.exit)}</td>
                  <td>{t.result}</td>
                  <td>{t.quantity}</td>
                  <td className={tone(t.gross)}>{signedRupees(t.gross)}</td>
                  <td>{rupees(t.charges, 2)}</td>
                  <td className={tone(t.net)}><b>{signedRupees(t.net)}</b></td>
                  <td>{rupees(t.equity)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {r.skipped.length > 0 && (
        <details style={{ marginTop: 14 }}>
          <summary className="small text-2" style={{ cursor: "pointer" }}>{r.skipped.length} sessions skipped — why</summary>
          <ul className="small text-2" style={{ margin: "8px 0 0", paddingLeft: 18 }}>{r.skipped.map((x) => <li key={x.day}>{x.day}: {x.reason}</li>)}</ul>
        </details>
      )}
      <ul className="small muted" style={{ margin: "14px 0 0", paddingLeft: 18 }}>{r.notes.map((n) => <li key={n}>{n}</li>)}</ul>
    </Card>
  );
}

const COMPARE: [string, (s: BacktestSaved["summary"]) => string][] = [
  ["Period", (s) => `${s.period.first_session} to ${s.period.last_session}`],
  ["Net profit / loss", (s) => `${signedRupees(s.net_pnl)} (${pct(s.net_pct)})`],
  ["Trades", (s) => String(s.trades)],
  ["Win rate", (s) => (s.win_rate === null ? "—" : `${s.win_rate}%`)],
  ["Average win", (s) => rupees(s.avg_win)],
  ["Average loss", (s) => rupees(s.avg_loss)],
  ["Profit factor", (s) => (s.profit_factor === null ? "—" : num(s.profit_factor))],
  ["Expectancy per trade", (s) => signedRupees(s.expectancy)],
  ["Max drawdown", (s) => `${rupees(s.max_drawdown)} (${pct(-s.max_drawdown_pct)})`],
  ["Charges paid", (s) => rupees(s.charges)],
  ["Prices from", (s) => s.source],
];

export function Backtest() {
  const qc = useQueryClient();
  const opts = useQuery({ queryKey: ["backtest-options"], queryFn: () => api<BacktestOptions>("/backtests/options") });
  const saved = useQuery({ queryKey: ["backtests"], queryFn: () => api<BacktestSaved[]>("/backtests") });
  const presets = useQuery({ queryKey: ["backtest-presets"], queryFn: () => api<{ name: string; config: Form }[]>("/backtests/presets") });
  const [f, setF] = useState<Form | null>(null);
  const [presetName, setPresetName] = useState("");
  const [progress, setProgress] = useState<{ done: number; total: number; current: string } | null>(null);
  const [results, setResults] = useState<BacktestResult[]>([]);
  const [failures, setFailures] = useState<{ symbol: string; error: string }[]>([]);
  const [picked, setPicked] = useState<string[]>([]);
  const o = opts.data;

  useEffect(() => {
    if (!o || f) return;
    const bar = o.bar_sizes.includes(5) ? 5 : (o.bar_sizes[0] ?? 5);
    setF({
      symbols: "RELIANCE", kind: "auto", lot: "", setup: "orb", sides: "both", bar, from: daysBefore(o.today, 59), to: o.today,
      stopKind: "or-mid", stopVal: "0.5", targetKind: "R", targetVal: "1.5", capital: String(o.defaults.capital),
      maxLoss: String(o.defaults.max_loss_per_trade), dailyCap: String(o.defaults.daily_loss_cap), costs: true, slippage: "0",
      orMinutes: String(o.defaults.or_minutes), expiry: o.defaults.entry_expiry, squareoff: o.defaults.squareoff,
    });
  }, [o, f]);

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setF((x) => (x ? { ...x, [k]: v } : x));
  const symbols = (f?.symbols ?? "").split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
  const running = progress !== null;

  async function run() {
    if (!f || !symbols.length) return;
    const done: BacktestResult[] = [];
    const failed: { symbol: string; error: string }[] = [];
    setResults([]);
    setFailures([]);
    for (const [i, symbol] of symbols.entries()) {
      setProgress({ done: i, total: symbols.length, current: symbol });
      try {
        done.push(await api<BacktestResult>("/backtests", { json: body(f, symbol, symbols.length === 1) }));
        setResults([...done]);
      } catch (e) {
        failed.push({ symbol, error: e instanceof Error ? e.message : String(e) });
        setFailures([...failed]);
      }
    }
    setProgress(null);
    void qc.invalidateQueries({ queryKey: ["backtests"] });
  }

  const open = useMutation({ mutationFn: (id: string) => api<BacktestResult>(`/backtests/${id}`), onSuccess: (r) => { setResults([r]); setFailures([]); window.scrollTo({ top: 0, behavior: "smooth" }); } });
  const remove = useMutation({
    mutationFn: (id: string) => api<BacktestSaved[]>(`/backtests/${id}`, { method: "DELETE" }),
    onSuccess: (_d, id) => { setPicked((p) => p.filter((x) => x !== id)); void qc.invalidateQueries({ queryKey: ["backtests"] }); },
  });
  const savePreset = useMutation({
    mutationFn: () => api("/backtests/presets", { json: { name: presetName, config: f } }),
    onSuccess: () => { setPresetName(""); void qc.invalidateQueries({ queryKey: ["backtest-presets"] }); },
  });
  const dropPreset = useMutation({
    mutationFn: (name: string) => api(`/backtests/presets?name=${encodeURIComponent(name)}`, { method: "DELETE" }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["backtest-presets"] }),
  });

  const setup = o && f ? o.setups[f.setup] : undefined;
  const compared = (saved.data ?? []).filter((r) => picked.includes(r.id));

  return (
    <>
      <PageHead title="Backtest" sub="Run a strategy over past sessions and see every trade it would have taken" right={<SourceBadge source={o?.source} />} />
      <ErrorBox error={opts.error ?? saved.error ?? open.error ?? remove.error} />
      {!o || !f ? <Loading h={320} /> : (
        <div className="split" style={{ gridTemplateColumns: "360px minmax(0,1fr)" }}>
          <div className="stack">
            <Card title="1 · What to test">
              <div className="stack">
                <div className="field"><label htmlFor="bt-setup">Strategy</label>
                  <select id="bt-setup" className="select" value={f.setup} onChange={(e) => {
                    const next = o.setups[e.target.value];
                    setF({ ...f, setup: e.target.value, stopKind: next && !next.stop_rules.includes(f.stopKind) ? (next.stop_rules[0] ?? "pct") : f.stopKind });
                  }}>
                    {Object.entries(o.setups).map(([k, v]) => <option key={k} value={k}>{v.label}</option>)}
                  </select>
                  <span className="small muted">{setup?.detail}</span>
                </div>
                <div className="field"><label htmlFor="bt-symbols">Instruments (separate several with commas)</label>
                  <input id="bt-symbols" className="input" value={f.symbols} onChange={(e) => set("symbols", e.target.value.toUpperCase())} placeholder="NIFTY, RELIANCE" />
                  <div className="row" style={{ gap: 6 }}>
                    {o.instruments.map((s) => (
                      <button key={s} type="button" className="btn btn-sm btn-ghost" style={{ height: 24, padding: "0 8px", border: "1px solid var(--border)" }}
                        onClick={() => set("symbols", symbols.includes(s) ? symbols.filter((x) => x !== s).join(", ") : [...symbols, s].join(", "))}>
                        {symbols.includes(s) ? "✓ " : ""}{s}
                      </button>
                    ))}
                  </div>
                </div>
                <div className="field"><label>Trade as</label>
                  <Seg value={f.kind} onChange={(v) => set("kind", v)} options={[{ value: "auto", label: "Automatic" }, { value: "equity", label: "Shares" }, { value: "future", label: "Future" }]} />
                  <span className="small muted">Automatic tests an index as its future and a company as shares.</span>
                </div>
                {f.kind !== "equity" && symbols.length === 1 && (
                  <div className="field"><label htmlFor="bt-lot">Lot size for a future (leave blank to look it up)</label>
                    <input id="bt-lot" className="input num" inputMode="numeric" value={f.lot} onChange={(e) => set("lot", e.target.value.replace(/[^\d]/g, ""))} placeholder="e.g. 65" /></div>
                )}
                <div className="field"><label>Direction</label>
                  <Seg value={f.sides} onChange={(v) => set("sides", v)} options={[{ value: "both", label: "Long & short" }, { value: "long", label: "Long only" }, { value: "short", label: "Short only" }]} />
                </div>
              </div>
            </Card>
            <Card title="2 · History">
              <div className="stack">
                <div className="field"><label>Timeframe</label>
                  <Seg value={f.bar} onChange={(v) => set("bar", v)} options={o.bar_sizes.map((m) => ({ value: m, label: `${m} min` }))} />
                  <span className="small muted">{o.source.label} has {o.history[String(f.bar)] ?? "limited"} of {f.bar}-minute history.</span>
                </div>
                <div className="row">
                  <div className="field" style={{ flex: 1 }}><label htmlFor="bt-from">From</label><input id="bt-from" className="input" type="date" value={f.from} max={f.to} onChange={(e) => set("from", e.target.value)} /></div>
                  <div className="field" style={{ flex: 1 }}><label htmlFor="bt-to">To</label><input id="bt-to" className="input" type="date" value={f.to} max={o.today} onChange={(e) => set("to", e.target.value)} /></div>
                </div>
              </div>
            </Card>
            <Card title="3 · Rules">
              <div className="stack">
                <div className="field"><label htmlFor="bt-stop">Stop</label>
                  <div className="row">
                    <select id="bt-stop" className="select" style={{ flex: 1, minWidth: 0 }} value={f.stopKind} onChange={(e) => set("stopKind", e.target.value)}>
                      {(setup?.stop_rules ?? []).map((k) => <option key={k} value={k}>{STOP_LABELS[k] ?? k}</option>)}
                    </select>
                    {(f.stopKind === "pct" || f.stopKind === "atr") && <input className="input num" style={{ width: 80 }} aria-label={f.stopKind === "pct" ? "Stop percent" : "ATR multiple"} value={f.stopVal} onChange={(e) => set("stopVal", e.target.value.replace(/[^\d.]/g, ""))} />}
                  </div>
                </div>
                <div className="field"><label htmlFor="bt-target">Target</label>
                  <div className="row">
                    <select id="bt-target" className="select" style={{ flex: 1, minWidth: 0 }} value={f.targetKind} onChange={(e) => set("targetKind", e.target.value as Form["targetKind"])}>
                      <option value="R">Multiple of the risk (R)</option><option value="pct">A set % from the entry</option>
                    </select>
                    <input className="input num" style={{ width: 80 }} aria-label="Target value" value={f.targetVal} onChange={(e) => set("targetVal", e.target.value.replace(/[^\d.]/g, ""))} />
                  </div>
                </div>
                <div className="row">
                  {f.setup === "orb" && <div className="field" style={{ flex: 1, minWidth: 130 }}><label htmlFor="bt-or">Opening range (min)</label><input id="bt-or" className="input num" value={f.orMinutes} onChange={(e) => set("orMinutes", e.target.value.replace(/[^\d]/g, ""))} /></div>}
                  {f.setup === "orb" && <div className="field" style={{ flex: 1, minWidth: 130 }}><label htmlFor="bt-exp">No entry after</label><input id="bt-exp" className="input" type="time" value={f.expiry} onChange={(e) => set("expiry", e.target.value)} /></div>}
                  <div className="field" style={{ flex: 1, minWidth: 130 }}><label htmlFor="bt-sq">Square off at</label><input id="bt-sq" className="input" type="time" value={f.squareoff} onChange={(e) => set("squareoff", e.target.value)} /></div>
                </div>
              </div>
            </Card>
            <Card title="4 · Money and costs">
              <div className="stack">
                <div className="field"><label htmlFor="bt-cap">Starting capital (₹)</label><input id="bt-cap" className="input num" value={f.capital} onChange={(e) => set("capital", e.target.value.replace(/[^\d.]/g, ""))} /></div>
                <div className="row">
                  <div className="field" style={{ flex: 1 }}><label htmlFor="bt-loss">Max loss a trade (₹)</label><input id="bt-loss" className="input num" value={f.maxLoss} onChange={(e) => set("maxLoss", e.target.value.replace(/[^\d.]/g, ""))} /></div>
                  <div className="field" style={{ flex: 1 }}><label htmlFor="bt-day">Daily loss limit (₹)</label><input id="bt-day" className="input num" value={f.dailyCap} onChange={(e) => set("dailyCap", e.target.value.replace(/[^\d.]/g, ""))} /></div>
                </div>
                <label className="row between" style={{ cursor: "pointer" }}>
                  <span>Include brokerage, taxes and exchange charges</span>
                  <input type="checkbox" checked={f.costs} onChange={(e) => set("costs", e.target.checked)} style={{ width: 18, height: 18, accentColor: "var(--accent)" }} />
                </label>
                <div className="field"><label htmlFor="bt-slip">Slippage on every fill (%)</label><input id="bt-slip" className="input num" value={f.slippage} onChange={(e) => set("slippage", e.target.value.replace(/[^\d.]/g, ""))} /></div>
              </div>
            </Card>
            <Card title="Saved setups">
              <div className="stack">
                {(presets.data ?? []).length === 0 && <span className="small muted">Save the settings above under a name to reuse them later.</span>}
                {(presets.data ?? []).map((p) => (
                  <div key={p.name} className="row between">
                    <button className="btn btn-sm" onClick={() => setF({ ...f, ...p.config })}>Load “{p.name}”</button>
                    <button className="btn btn-sm btn-ghost" onClick={() => dropPreset.mutate(p.name)} aria-label={`Delete saved setup ${p.name}`}>Delete</button>
                  </div>
                ))}
                <div className="row">
                  <input className="input" style={{ flex: 1, minWidth: 0 }} placeholder="Name for these settings" aria-label="Name for these settings" value={presetName} onChange={(e) => setPresetName(e.target.value)} />
                  <button className="btn btn-sm" disabled={!presetName.trim() || savePreset.isPending} onClick={() => savePreset.mutate()}>Save setup</button>
                </div>
                <ErrorBox error={savePreset.error ?? dropPreset.error ?? presets.error} />
              </div>
            </Card>
            <button className="btn btn-primary" style={{ height: 46, fontSize: 16 }} disabled={running || !symbols.length} onClick={() => void run()}>
              {running ? <><Spinner /> Running…</> : "Run backtest"}
            </button>
          </div>

          <div className="stack">
            {progress && (
              <Card title="Running">
                <div className="row between small text-2"><span>Testing {progress.current} — fetching its history and replaying each session</span><span className="num">{progress.done} of {progress.total} done</span></div>
                <div role="progressbar" aria-valuemin={0} aria-valuemax={progress.total} aria-valuenow={progress.done} style={{ height: 8, borderRadius: 99, background: "var(--surface-2)", marginTop: 8, overflow: "hidden" }}>
                  <div style={{ width: `${Math.max(4, (progress.done / progress.total) * 100)}%`, height: "100%", background: "var(--accent)", transition: "width .3s" }} />
                </div>
              </Card>
            )}
            {failures.map((x) => (
              <div key={x.symbol} className="banner block" role="alert"><div><div className="banner-title" style={{ fontSize: 15 }}>{x.symbol} could not be tested</div><div className="small text-2">{x.error}</div></div></div>
            ))}
            {results.map((r) => <ResultView key={r.id ?? r.name} r={r} />)}
            {!running && !results.length && !failures.length && (
              <Card>
                <div className="empty">
                  <b>Nothing run yet.</b><br />Choose a strategy and an instrument on the left, then press <b>Run backtest</b>.<br />
                  <span className="small">Each result is saved below automatically. To stress-test one planned trade against thousands of simulated sessions, use the Time Machine in <Link to="/trade" style={{ color: "var(--accent)", fontWeight: 600 }}>Trade → Odds</Link>.</span>
                </div>
              </Card>
            )}
            <Card title={`Saved results · ${(saved.data ?? []).length}`} right={picked.length > 0 ? <button className="btn btn-sm btn-ghost" onClick={() => setPicked([])}>Clear selection</button> : <span className="small muted">Tick two or more to compare</span>}>
              {saved.isLoading ? <Loading h={80} /> : (saved.data ?? []).length === 0 ? <div className="empty" style={{ padding: "22px 16px" }}>Finished backtests are kept here.</div> : (
                <div className="table-wrap">
                  <table className="table">
                    <thead><tr><th>Compare</th><th style={{ textAlign: "left" }}>Backtest</th><th>Net P/L</th><th>Trades</th><th>Win rate</th><th>Max drawdown</th><th></th></tr></thead>
                    <tbody>
                      {(saved.data ?? []).map((r) => (
                        <tr key={r.id}>
                          <td><input type="checkbox" aria-label={`Compare ${r.name}`} checked={picked.includes(r.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, r.id] : picked.filter((x) => x !== r.id))} style={{ width: 17, height: 17, accentColor: "var(--accent)" }} /></td>
                          <td style={{ textAlign: "left", whiteSpace: "normal" }}><b>{r.name}</b><div className="small muted">run {dateShort(r.created_at)} {time(r.created_at)} · {r.summary.source}</div></td>
                          <td className={tone(r.summary.net_pnl)}>{signedRupees(r.summary.net_pnl)} <span className="small">({pct(r.summary.net_pct)})</span></td>
                          <td>{r.summary.trades}</td>
                          <td>{r.summary.win_rate === null ? "—" : `${r.summary.win_rate}%`}</td>
                          <td>{rupees(r.summary.max_drawdown)}</td>
                          <td><span className="row" style={{ gap: 6, justifyContent: "flex-end", flexWrap: "nowrap" }}>
                            <button className="btn btn-sm" disabled={open.isPending} onClick={() => open.mutate(r.id)}>Open</button>
                            <button className="btn btn-sm btn-ghost" disabled={remove.isPending} onClick={() => remove.mutate(r.id)} aria-label={`Delete ${r.name}`}>Delete</button>
                          </span></td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>
            {compared.length >= 2 && (
              <Card title={`Comparison · ${compared.length} backtests`}>
                <div className="table-wrap">
                  <table className="table">
                    <thead><tr><th></th>{compared.map((r) => <th key={r.id} style={{ whiteSpace: "normal", minWidth: 150 }}>{r.name}</th>)}</tr></thead>
                    <tbody>
                      {COMPARE.map(([label, get]) => (
                        <tr key={label}><td className="text-2">{label}</td>{compared.map((r) => <td key={r.id}>{get(r.summary)}</td>)}</tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </Card>
            )}
          </div>
        </div>
      )}
    </>
  );
}
