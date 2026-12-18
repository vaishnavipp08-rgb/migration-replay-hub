import { useEffect, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { supabase } from "@/integrations/supabase/client";
import { api, ApiError } from "@/lib/idt/api";
import type { Alert, Status } from "@/lib/idt/types";
import { clock, time } from "@/lib/idt/format";
import { Badge, ErrorBox, Icons, SourceBadge } from "./ui";
import { useAlertStream } from "./screens/Alerts";
import { DhanBanner, hoursLeft } from "./DhanSession";

export const NAV = [
  { to: "/", label: "Markets", icon: Icons.markets, exact: true, tab: true },
  { to: "/options", label: "Options", icon: Icons.options, exact: false, tab: true },
  { to: "/strategy", label: "Strategy", icon: Icons.strategy, exact: false, tab: false },
  { to: "/backtest", label: "Backtest", icon: Icons.backtest, exact: false, tab: true },
  { to: "/trade", label: "Trade", icon: Icons.trade, exact: false, tab: true },
  { to: "/alerts", label: "Alerts", icon: Icons.alerts, exact: false, tab: false },
  { to: "/journal", label: "Journal", icon: Icons.journal, exact: false, tab: false },
  { to: "/research", label: "Research", icon: Icons.research, exact: false, tab: false },
  { to: "/settings", label: "Settings", icon: Icons.settings, exact: false, tab: false },
] as const;

/** The actual current time in India, from this device's clock. Independent of the market clock. */
function IstNow() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(id);
  }, []);
  return <span title="Actual current Indian Standard Time, from this device's clock">IST now · {clock(now)}</span>;
}

export async function signOut(clear: () => void) {
  await supabase.auth.signOut();
  clear();
}

export function Shell({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [toast, setToast] = useState<string | null>(null);
  const status = useQuery({ queryKey: ["status"], queryFn: () => api<Status>("/status"), refetchInterval: 60_000, retry: false });
  useAlertStream((a: Alert) => {
    setToast(`${a.label} — observed ${a.observed ?? ""}`);
    setTimeout(() => setToast(null), 8000);
  });
  const halt = useMutation({
    mutationFn: (on: boolean) => api<{ halt: boolean }>("/halt", { json: { on } }),
    onSuccess: () => qc.invalidateQueries(),
  });
  const s = status.data;
  const refused = status.error instanceof ApiError && status.error.status === 403;

  return (
    <div className="shell">
      <aside className="sidebar">
        <div className="brand"><span className="brand-mark">{Icons.logo}</span>Indian Day Trader</div>
        {NAV.map((n) => (
          <Link key={n.to} to={n.to} className="nav-item" activeProps={{ className: "nav-item active" }} activeOptions={{ exact: n.exact }}>
            {n.icon}{n.label}
          </Link>
        ))}
        <div className="sidebar-foot stack" style={{ gap: 6 }}>
          <IstNow />
          {s ? (
            <>
              <div className="row" style={{ gap: 6 }}><Badge tone="warn">Paper trading only</Badge><SourceBadge source={s.source} /></div>
              <span>Market {s.phase} · {time(s.now)} IST</span>
              {s.demo && <span>Market clock is simulated (demo), not the real time.</span>}
              {!s.halt && (
                <button className="btn btn-sm" style={{ color: "var(--down)", marginTop: 4 }} disabled={halt.isPending} onClick={() => halt.mutate(true)}>
                  Emergency stop
                </button>
              )}
              {s.dhan && <span>Dhan {s.dhan.connected ? (s.dhan.source === "totp" ? hoursLeft(s.dhan) : "connected") : "not connected"}</span>}
            </>
          ) : <span>{status.isLoading ? "Connecting…" : "Not connected"}</span>}
          <span>Never places real orders.</span>
        </div>
      </aside>
      <main className="main">
        {refused && (
          <div className="banner block" style={{ marginBottom: 18, alignItems: "center", flexWrap: "wrap" }}>
            <div style={{ flex: 1, minWidth: 220 }}>
              <div className="banner-title" style={{ fontSize: 15 }}>This app is private</div>
              <div className="small text-2">It already belongs to another account. Sign in with the owner's account to use it.</div>
            </div>
            <button className="btn btn-sm" onClick={() => void signOut(() => qc.clear())}>Sign out</button>
          </div>
        )}
        {status.error && !refused && (
          <div className="banner warn" style={{ marginBottom: 18 }}>
            <div>
              <div className="banner-title" style={{ fontSize: 15 }}>Not connected</div>
              <div className="small text-2">{status.error.message}</div>
            </div>
          </div>
        )}
        {s?.halt && (
          <div className="banner block" role="alert" style={{ marginBottom: 18, alignItems: "center", flexWrap: "wrap" }}>
            <div style={{ flex: 1, minWidth: 220 }}>
              <div className="banner-title" style={{ fontSize: 15 }}>Emergency stop is ON</div>
              <div className="small text-2">No new paper trades can be opened until you switch it off. Open positions stay as they are.</div>
            </div>
            <button className="btn btn-sm" disabled={halt.isPending} onClick={() => halt.mutate(false)}>Switch off</button>
          </div>
        )}
        <ErrorBox error={halt.error} />
        {s?.dhan && <DhanBanner status={s.dhan} />}
        {!refused && children}
      </main>
      <nav className="tabbar">
        {NAV.filter((n) => n.tab).map((n) => (
          <Link key={n.to} to={n.to} activeProps={{ className: "active" }} activeOptions={{ exact: n.exact }}>
            {n.icon}{n.label}
          </Link>
        ))}
        <Link to="/more" activeProps={{ className: "active" }}>{Icons.more}More</Link>
      </nav>
      {toast && <div className="toast" role="status">🔔 {toast}</div>}
    </div>
  );
}

export function More() {
  return (
    <div className="stack">
      <h1 style={{ margin: "0 0 6px", fontSize: 26 }}>More</h1>
      {NAV.filter((n) => !n.tab).map((n) => (
        <Link key={n.to} to={n.to} className="card row" style={{ padding: 16 }}>
          <span style={{ width: 22, color: "var(--accent)" }}>{n.icon}</span><b>{n.label}</b>
        </Link>
      ))}
    </div>
  );
}
