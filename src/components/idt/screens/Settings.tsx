import { useEffect, useState } from "react";
import { useSession } from "@/hooks/use-session";
import { ChangePassword } from "../ChangePassword";
import { signOut } from "../Shell";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api } from "@/lib/idt/api";
import { Badge, Card, ErrorBox, PageHead, Seg, SourceBadge } from "../ui";
import { DhanCardBody } from "../DhanSession";
import type { Status } from "@/lib/idt/types";

type Theme = "system" | "light" | "dark";

export function applyTheme(t: Theme) {
  if (t === "system") document.documentElement.removeAttribute("data-theme");
  else document.documentElement.setAttribute("data-theme", t);
  try { localStorage.setItem("idt.theme", t); } catch { /* ignore */ }
}

export function storedTheme(): Theme {
  try { return (localStorage.getItem("idt.theme") as Theme) || "system"; } catch { return "system"; }
}

interface Config { config: Record<string, string | number | boolean>; editable: string[]; data_provider: string }

const LABELS: Record<string, string> = {
  capital: "Paper capital (₹)", max_loss_per_trade: "Max loss per trade (₹)", daily_loss_cap: "Daily loss limit (₹)",
  max_trades_per_day: "Max trades per day", max_open_positions: "Max open positions", leverage_cap: "Leverage cap (×)", or_minutes: "Opening range (minutes)",
  entry_expiry: "ORB expires at", entry_cutoff: "No new entries after", squareoff: "Square off by",
  min_premium: "Minimum option premium (₹)", stale_quote_seconds: "Stale price limit (s)",
  allow_short: "Allow shorting", allow_naked: "Allow naked short options", block_expiry_day_selling: "Block expiry-day selling",
  require_ban_check: "Require F&O ban check",
};

export function Settings() {
  const qc = useQueryClient();
  const session = useSession();
  const [theme, setTheme] = useState<Theme>(storedTheme());
  const [draft, setDraft] = useState<Record<string, string | number | boolean>>({});
  const cfg = useQuery({ queryKey: ["config"], queryFn: () => api<Config>("/config"), retry: false });
  const status = useQuery({ queryKey: ["status"], queryFn: () => api<Status>("/status"), retry: false });
  useEffect(() => { if (cfg.data) setDraft(cfg.data.config); }, [cfg.data]);
  const save = useMutation({
    mutationFn: (changes: object) => api<Config>("/config", { method: "PATCH", json: changes }),
    onSuccess: () => qc.invalidateQueries(),
  });
  const changed = cfg.data ? Object.fromEntries(Object.entries(draft).filter(([k, v]) => k in LABELS && cfg.data!.config[k] !== v)) : {};
  const src = status.data?.source;

  return (
    <>
      <PageHead title="Settings" />
      <ErrorBox error={cfg.error ?? status.error} />
      <div className="grid grid-2">
        <Card title="Prices" right={<SourceBadge source={src} />}>
          <div className="stack">
            {cfg.data && (
              <Seg value={String(cfg.data.config["data_source"] ?? "auto")} onChange={(v) => save.mutate({ data_source: v })}
                options={[{ value: "auto", label: "Real market prices" }, { value: "demo", label: "Practice session" }]} />
            )}
            <span className="small text-2">{src?.note}</span>
            <span className="small muted">Real market prices use your Dhan account when it is connected (live), otherwise a free delayed feed. The practice session is a recorded day you can use at any hour: its prices are not today's.</span>
          </div>
        </Card>
        <Card title="Paper trading" right={<Badge tone="warn">Paper trading only</Badge>}>
          <div className="stack">
            <span className="small text-2">Every trade in this app is simulated. It cannot send an order to a broker and no real money moves.</span>
            <label className="row between" style={{ cursor: "pointer" }}>
              <span>Emergency stop (block new paper trades)</span>
              <input type="checkbox" checked={!!status.data?.halt} disabled={!status.data} onChange={(e) => save.mutate({ halt: e.target.checked })} style={{ width: 18, height: 18, accentColor: "var(--accent)" }} />
            </label>
          </div>
        </Card>
        {status.data?.dhan ? <Card title="Dhan session"><DhanCardBody status={status.data.dhan} /></Card> : (
          <Card title="Live broker prices (optional)">
            <span className="small text-2">Option chains, broker margins and live (not delayed) prices need a Dhan account with its data plan. To connect one, ask in the Lovable chat to "connect Dhan" — you will be asked for your Dhan client ID and PIN in a secure box.</span>
          </Card>
        )}
        <Card title="Account">
          <div className="stack">
            <span className="text-2">{session?.user.email ?? "Signed in"}</span>
            <div className="row" style={{ gap: 8 }}>
              <button className="btn btn-sm" onClick={() => void signOut(() => qc.clear())}>Sign out</button>
            </div>
            <ChangePassword />
          </div>
        </Card>
        <Card title="Appearance">
          <Seg value={theme} onChange={(t) => { setTheme(t); applyTheme(t); }} options={[{ value: "system", label: "System" }, { value: "light", label: "Light" }, { value: "dark", label: "Dark" }]} />
        </Card>
        {cfg.data && (
          <Card title="Risk limits" right={<button className="btn btn-sm btn-primary" disabled={!Object.keys(changed).length || save.isPending} onClick={() => save.mutate(changed)}>Save {Object.keys(changed).length || ""}</button>}>
            <div className="stack">
              {Object.keys(LABELS).filter((k) => k in draft).map((k) => (
                typeof draft[k] === "boolean" ? (
                  <label key={k} className="row between" style={{ cursor: "pointer" }}>
                    <span>{LABELS[k]}</span>
                    <input type="checkbox" checked={draft[k] as boolean} onChange={(e) => setDraft({ ...draft, [k]: e.target.checked })} style={{ width: 18, height: 18, accentColor: "var(--accent)" }} />
                  </label>
                ) : (
                  <div key={k} className="row between">
                    <label className="text-2" htmlFor={k}>{LABELS[k]}</label>
                    <input id={k} className="input num" style={{ width: 130, textAlign: "right" }} value={String(draft[k])}
                      onChange={(e) => setDraft({ ...draft, [k]: typeof cfg.data!.config[k] === "number" ? Number(e.target.value) || 0 : e.target.value })} />
                  </div>
                )
              ))}
              {draft["allow_naked"] === true && <div className="banner warn small">Naked short options can lose far more than the premium collected.</div>}
              <ErrorBox error={save.error} />
            </div>
          </Card>
        )}
      </div>
    </>
  );
}
