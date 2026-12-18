import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/idt/api";
import type { PaperDesk as Desk } from "@/lib/idt/types";
import { dateShort, num, rupees, signedRupees, time, tone } from "@/lib/idt/format";
import { Badge, Card, ErrorBox, Loading, SourceBadge, Stat } from "../ui";

/** The simulated account: money, open paper positions and the emergency stop. */
export function PaperDesk() {
  const qc = useQueryClient();
  const desk = useQuery({ queryKey: ["positions"], queryFn: () => api<Desk>("/positions"), refetchInterval: 30_000 });
  const refresh = () => qc.invalidateQueries();
  const close = useMutation({ mutationFn: (id: string) => api<Desk>("/positions/close", { json: { id } }), onSuccess: refresh });
  const halt = useMutation({ mutationFn: (on: boolean) => api("/halt", { json: { on } }), onSuccess: refresh });
  const d = desk.data;
  if (desk.isLoading) return <div style={{ marginBottom: 18 }}><Loading h={150} /></div>;
  return (
    <div className="stack" style={{ marginBottom: 22 }}>
      <ErrorBox error={desk.error ?? close.error ?? halt.error} />
      {d && (
        <Card title="Paper account" right={<span className="row" style={{ gap: 6 }}><Badge tone="warn">Paper trading only</Badge><SourceBadge source={d.source} /></span>}>
          <div className="stats">
            <Stat k="Starting capital" v={rupees(d.account.capital)} />
            <Stat k="Closed P/L" v={signedRupees(d.account.realised)} tone={tone(d.account.realised)} hint={`${d.account.closed_trades} closed, ${d.account.wins} won`} />
            <Stat k="Open P/L" v={d.account.unrealised === null ? "no price" : signedRupees(d.account.unrealised)} tone={tone(d.account.unrealised)} />
            <Stat k="Account value" v={d.account.equity === null ? "—" : rupees(d.account.equity)} />
            <Stat k="Today" v={signedRupees(d.account.realised_today)} tone={tone(d.account.realised_today)} hint={`${d.account.trades_today} of ${d.limits.max_trades_per_day} trades · loss limit ${rupees(d.limits.daily_loss_cap)}`} />
          </div>
          <div className="row between" style={{ marginTop: 14 }}>
            <span className="small text-2">Max loss per trade {rupees(d.limits.max_loss_per_trade)} · up to {d.limits.max_open_positions} open positions</span>
            {d.halt
              ? <button className="btn btn-sm" disabled={halt.isPending} onClick={() => halt.mutate(false)}>Switch emergency stop off</button>
              : <button className="btn btn-sm" style={{ color: "var(--down)" }} disabled={halt.isPending} onClick={() => halt.mutate(true)}>Emergency stop: block new trades</button>}
          </div>
        </Card>
      )}
      {d && (
        <Card title={`Paper positions · ${d.positions.length} open`} right={<span className="small muted">checked {time(d.as_of)} IST</span>}>
          {d.closed_now.map((c) => (
            <div key={c.hash} className={`banner ${Number(c.pnl) >= 0 ? "pass" : "block"}`} style={{ marginBottom: 10 }}>
              <div><div className="banner-title" style={{ fontSize: 15 }}>{c.symbol} closed at its {c.reason}: {signedRupees(c.pnl)}</div>
                <div className="small text-2">After {rupees(c.charges)} charges. Saved in the Journal.</div></div>
            </div>
          ))}
          {d.positions.length === 0 ? <div className="empty" style={{ padding: "22px 16px" }}>No open paper positions. Work through the steps below to open one.</div> : (
            <div className="table-wrap">
              <table className="table">
                <thead><tr><th>Position</th><th>Opened</th><th>Entry</th><th>Now</th><th>Stop</th><th>Target</th><th>Open P/L</th><th></th></tr></thead>
                <tbody>
                  {d.positions.map((p) => (
                    <tr key={p.id}>
                      <td><b>{p.symbol}</b> <span className="small muted">{p.kind}{p.side ? ` · ${p.side}` : ""}</span>
                        {p.legs.map((l) => <div key={l.symbol} className="small text-2">{l.side} {l.quantity} × {l.symbol}</div>)}</td>
                      <td className="small">{dateShort(p.opened)} {time(p.opened)}</td>
                      <td>{p.legs.map((l) => <div key={l.symbol}>{num(l.price)}</div>)}</td>
                      <td>{p.legs.map((l) => <div key={l.symbol}>{num(p.marks[l.symbol])}</div>)}</td>
                      <td>{p.stop_pnl != null ? signedRupees(p.stop_pnl) : num(p.underlying_stop ?? p.stop)}</td>
                      <td>{p.target_pnl != null ? signedRupees(p.target_pnl) : num(p.underlying_target ?? p.target)}</td>
                      <td className={tone(p.unrealised)}>{p.unrealised === null ? "no price" : signedRupees(p.unrealised)}</td>
                      <td><button className="btn btn-sm" disabled={close.isPending} onClick={() => close.mutate(p.id)}>Close now</button></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <p className="small muted" style={{ margin: "12px 0 0" }}>{d.note}</p>
        </Card>
      )}
    </div>
  );
}
