import { rupees } from "@/lib/idt/format";
import { linear, ticks } from "./svg";

interface Point { day: string; equity: number; drawdown: number }

/** Account value after each session (line) with the fall from the highest value so far underneath (bars). */
export function EquityChart({ points, capital }: { points: Point[]; capital: number }) {
  const W = 900, H = 380, L = 104, R = 14, T = 14, B = 30, GAP = 30, DD = 90;
  const eqBottom = H - B - DD - GAP;
  const values = [capital, ...points.map((p) => p.equity)];
  const lo = Math.min(...values), hi = Math.max(...values);
  const pad = (hi - lo) * 0.1 || capital * 0.01 || 1;
  const n = points.length;
  const sx = linear(0, Math.max(n, 1), L, W - R);
  const sy = linear(lo - pad, hi + pad, eqBottom, T);
  const worst = Math.min(0, ...points.map((p) => p.drawdown));
  const sd = linear(0, worst || -1, H - B - DD, H - B);
  const line = `M${sx(0).toFixed(1)},${sy(capital).toFixed(1)}` + points.map((p, i) => `L${sx(i + 1).toFixed(1)},${sy(p.equity).toFixed(1)}`).join("");
  const last = points[n - 1];
  const up = !last || last.equity >= capital;
  const bar = Math.max(1, ((W - R - L) / Math.max(n, 1)) * 0.7);
  const label = (i: number) => (points[i]?.day ?? "").slice(5);
  const marks = n <= 1 ? [0] : [0, Math.floor((n - 1) / 2), n - 1];
  return (
    <svg viewBox={`0 0 ${W} ${H}`} style={{ width: "100%", height: "auto", display: "block" }} role="img"
      aria-label={`Account value from ${rupees(capital)} to ${rupees(last?.equity ?? capital)}; deepest fall ${rupees(worst)}`}>
      {ticks(lo - pad, hi + pad, 4).map((v) => (
        <g key={v}>
          <line x1={L} x2={W - R} y1={sy(v)} y2={sy(v)} stroke="var(--border)" strokeWidth="1" />
          <text x={L - 8} y={sy(v) + 4} textAnchor="end" fontSize="15" fill="var(--muted)">{rupees(v)}</text>
        </g>
      ))}
      <line x1={L} x2={W - R} y1={sy(capital)} y2={sy(capital)} stroke="var(--muted)" strokeDasharray="4 4" strokeWidth="1" />
      <path d={line} fill="none" stroke={up ? "var(--up)" : "var(--down)"} strokeWidth="2.2" strokeLinejoin="round" />
      <text x={L} y={H - B - DD - 9} fontSize="15" fill="var(--muted)">Fall from the highest value</text>
      <line x1={L} x2={W - R} y1={sd(0)} y2={sd(0)} stroke="var(--border)" strokeWidth="1" />
      {points.map((p, i) => p.drawdown < 0 && (
        <rect key={p.day} x={sx(i + 1) - bar / 2} y={sd(0)} width={bar} height={Math.max(0, sd(p.drawdown) - sd(0))} fill="var(--down)" opacity="0.55" />
      ))}
      <text x={L - 8} y={sd(worst || -1) + 4} textAnchor="end" fontSize="15" fill="var(--muted)">{rupees(worst)}</text>
      {marks.map((i) => <text key={i} x={sx(i + 1)} y={H - 8} textAnchor={i === 0 ? "start" : i === n - 1 ? "end" : "middle"} fontSize="15" fill="var(--muted)">{label(i)}</text>)}
    </svg>
  );
}
