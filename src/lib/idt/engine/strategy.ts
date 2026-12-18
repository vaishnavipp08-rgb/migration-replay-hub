/* eslint-disable @typescript-eslint/no-explicit-any */
// Multi-leg option/futures strategies: builders, payoff, breakevens, Greeks and naked-risk detection.
import * as fno from "./fno";
import type { OptionChain, OptionQuote } from "./fno";
import { yearsToExpiry } from "./market";
import { UserError, g, rnd, type J } from "./util";

export interface Leg {
  kind: "CE" | "PE" | "FUT";
  strike: number; // 0 for FUT
  side: 1 | -1; // +1 buy, -1 sell
  lots: number;
  premium: number; // entry price per unit
  expiry: string;
  iv: number; // decimal (0.13)
  security_id: string;
  symbol: string;
}

export function legsFromDicts(items: J[] | null | undefined): Leg[] {
  return (items ?? []).map((it) => ({
    kind: it.kind, strike: Number(it.strike), side: it.side, lots: Number(it.lots), premium: Number(it.premium),
    expiry: it.expiry, iv: Number(it.iv ?? 0), security_id: String(it.security_id ?? ""), symbol: it.symbol ?? "",
  }));
}

export function valueAtExpiry(leg: Leg, s: number): number {
  if (leg.kind === "CE") return Math.max(s - leg.strike, 0);
  if (leg.kind === "PE") return Math.max(leg.strike - s, 0);
  return s;
}

export function pnlAtExpiry(legs: Leg[], s: number, lot: number): number {
  let total = 0;
  for (const leg of legs) total += leg.side * (valueAtExpiry(leg, s) - leg.premium) * leg.lots * lot;
  return total;
}

/** Mark-to-model P/L before expiry (Black-Scholes, constant IV). */
export function pnlNow(legs: Leg[], s: number, moment: number, r: number, lot: number, ivShift = 0): number {
  let total = 0;
  for (const leg of legs) {
    const value = leg.kind === "FUT" ? s
      : fno.bsPriceFast(s, leg.strike, yearsToExpiry(leg.expiry, moment), r, Math.max(leg.iv + ivShift, 0.01), leg.kind);
    total += leg.side * (value - leg.premium) * leg.lots * lot;
  }
  return total;
}

/** > 0: premium paid. < 0: credit received. */
export function netDebit(legs: Leg[], lot: number): number {
  let total = 0;
  for (const l of legs) if (l.kind !== "FUT") total += l.side * l.premium * l.lots * lot;
  return total;
}

/** Short options not covered lot-for-lot by longs of the same type (calls may be covered by long futures). */
export function nakedLegs(legs: Leg[]): string[] {
  const lots = (kind: string, side: number) => legs.filter((l) => l.kind === kind && l.side === side).reduce((t, l) => t + l.lots, 0);
  const issues: string[] = [];
  if (lots("CE", -1) > lots("CE", 1) + lots("FUT", 1)) issues.push("uncovered short call (unlimited upside risk)");
  if (lots("PE", -1) > lots("PE", 1) + lots("FUT", -1)) issues.push("uncovered short put (large downside risk)");
  if (lots("FUT", -1) > lots("CE", 1)) issues.push("short futures");
  return issues;
}

export function analyze(legs: Leg[], spot: number, lot: number): J {
  const ks = legs.filter((l) => l.kind !== "FUT").map((l) => l.strike);
  const hi = Math.max(spot * 1.5, ...ks.map((k) => k * 1.5));
  const pts = new Set<number>([...ks, spot]);
  for (let i = 0; i <= 3000; i++) pts.add((hi * i) / 3000);
  const grid = [...pts].sort((a, b) => a - b);
  const pnl = grid.map((x) => pnlAtExpiry(legs, x, lot));
  const slopeRight = legs.filter((l) => l.kind === "CE" || l.kind === "FUT").reduce((t, l) => t + l.side * l.lots, 0);
  const breakevens: number[] = [];
  for (let i = 1; i < grid.length; i++) {
    const a = pnl[i - 1] as number;
    const b = pnl[i] as number;
    const x0 = grid[i - 1] as number;
    const x1 = grid[i] as number;
    if (b === 0 && a !== 0) breakevens.push(x1);
    else if (a * b < 0) breakevens.push(x0 + ((x1 - x0) * -a) / (b - a));
  }
  const unlimitedProfit = slopeRight > 0;
  const unlimitedLoss = slopeRight < 0;
  const net = netDebit(legs, lot);
  return {
    lot_size: lot, net_premium: rnd(net), premium_type: net > 0 ? "debit" : "credit",
    max_profit: unlimitedProfit ? null : rnd(Math.max(...pnl)), max_loss: unlimitedLoss ? null : rnd(Math.min(...pnl)),
    unlimited_profit: unlimitedProfit, unlimited_loss: unlimitedLoss, breakevens: breakevens.map((b) => rnd(b)),
    pnl_at_spot: rnd(pnlAtExpiry(legs, spot, lot)), naked: nakedLegs(legs),
  };
}

export function aggregateGreeks(legs: Leg[], spot: number, moment: number, r: number, lot: number) {
  const out = { delta: 0, gamma: 0, theta: 0, vega: 0 };
  for (const leg of legs) {
    const units = leg.side * leg.lots * lot;
    if (leg.kind === "FUT") {
      out.delta += units;
      continue;
    }
    const gk = fno.greeks(spot, leg.strike, yearsToExpiry(leg.expiry, moment), r, Math.max(leg.iv, 0.01), leg.kind);
    out.delta += gk.delta * units;
    out.gamma += gk.gamma * units;
    out.theta += gk.theta * units;
    out.vega += gk.vega * units;
  }
  return { delta: rnd(out.delta), gamma: rnd(out.gamma), theta: rnd(out.theta), vega: rnd(out.vega) };
}

// --- builders ------------------------------------------------------------------------

export function strikeStep(chain: OptionChain): number {
  const s = fno.strikes(chain);
  const diffs: number[] = [];
  for (let i = 1; i < s.length; i++) {
    const d = (s[i] as number) - (s[i - 1] as number);
    if (d > 0) diffs.push(d);
  }
  return diffs.length ? Math.min(...diffs) : 50;
}

/** Pay the ask when buying, receive the bid when selling, if a two-sided quote exists. */
function price(q: OptionQuote, side: number): number {
  if (q.bid > 0 && q.ask > 0) return side > 0 ? q.ask : q.bid;
  return q.ltp;
}

export function makeLeg(chain: OptionChain, strike: number, kind: "CE" | "PE", side: 1 | -1, lots = 1): Leg {
  const row = fno.chainRow(chain, strike);
  const q = row ? (kind === "CE" ? row.ce : row.pe) : null;
  if (!q || q.ltp <= 0) throw new UserError(`No live quote for ${chain.underlying} ${chain.expiry} ${g(strike)} ${kind}`);
  return { kind, strike, side, lots, premium: rnd(price(q, side)), expiry: chain.expiry, iv: rnd(q.iv / 100, 4),
           security_id: q.security_id, symbol: `${chain.underlying} ${chain.expiry} ${g(strike)} ${kind}` };
}

export function strikeByDelta(chain: OptionChain, kind: "CE" | "PE", target: number): number {
  const key = kind === "CE" ? "ce" : "pe";
  const rows = chain.rows.filter((r) => r[key] && r[key]!.delta);
  if (!rows.length) throw new UserError(`No ${kind} deltas in the chain`);
  let best = rows[0]!;
  for (const r of rows) {
    if (Math.abs(Math.abs(r[key]!.delta) - target) < Math.abs(Math.abs(best[key]!.delta) - target)) best = r;
  }
  return best.strike;
}

export const STRATEGIES: Record<string, string> = {
  "long-call": "Buy CE (ATM + offset)",
  "long-put": "Buy PE (ATM - offset)",
  "short-call": "Sell CE (naked; needs allow_naked)",
  "short-put": "Sell PE (naked; needs allow_naked)",
  "bull-call-spread": "Buy ATM CE, sell CE `width` steps higher (debit)",
  "bear-put-spread": "Buy ATM PE, sell PE `width` steps lower (debit)",
  "bull-put-spread": "Sell PE `offset` steps below ATM, buy PE `width` further (credit)",
  "bear-call-spread": "Sell CE `offset` steps above ATM, buy CE `width` further (credit)",
  "long-straddle": "Buy ATM CE + PE",
  "short-straddle": "Sell ATM CE + PE (naked)",
  "long-strangle": "Buy CE/PE `offset` steps OTM (or by --delta)",
  "short-strangle": "Sell CE/PE `offset` steps OTM or by --delta (naked)",
  "iron-condor": "Short strangle `offset` + long wings `width` further (defined risk)",
  "iron-fly": "Short ATM straddle + long wings `width` away (defined risk)",
};

export function build(name: string, chain: OptionChain, lots = 1, offset = 0, width = 2, delta: number | null = null): Leg[] {
  if (!(name in STRATEGIES)) throw new UserError(`Unknown strategy ${name}. Choose from: ${Object.keys(STRATEGIES).join(", ")}`);
  const step = strikeStep(chain);
  const mid = fno.atm(chain);
  const up = (n: number) => mid + n * step;
  const dn = (n: number) => mid - n * step;
  const ce = (k: number, side: 1 | -1) => makeLeg(chain, k, "CE", side, lots);
  const pe = (k: number, side: 1 | -1) => makeLeg(chain, k, "PE", side, lots);
  const otm = Math.max(offset, 1);
  const callK = () => (delta ? strikeByDelta(chain, "CE", delta) : up(otm));
  const putK = () => (delta ? strikeByDelta(chain, "PE", delta) : dn(otm));
  switch (name) {
    case "long-call": return [ce(up(offset), 1)];
    case "long-put": return [pe(dn(offset), 1)];
    case "short-call": return [ce(delta ? callK() : up(offset), -1)];
    case "short-put": return [pe(delta ? putK() : dn(offset), -1)];
    case "bull-call-spread": return [ce(up(offset), 1), ce(up(offset + width), -1)];
    case "bear-put-spread": return [pe(dn(offset), 1), pe(dn(offset + width), -1)];
    case "bull-put-spread": return [pe(dn(offset), -1), pe(dn(offset + width), 1)];
    case "bear-call-spread": return [ce(up(offset), -1), ce(up(offset + width), 1)];
    case "long-straddle": return [ce(mid, 1), pe(mid, 1)];
    case "short-straddle": return [ce(mid, -1), pe(mid, -1)];
    case "long-strangle": return [ce(callK(), 1), pe(putK(), 1)];
    case "short-strangle": return [ce(callK(), -1), pe(putK(), -1)];
    case "iron-condor": {
      const c = callK();
      const p = putK();
      return [ce(c, -1), ce(c + width * step, 1), pe(p, -1), pe(p - width * step, 1)];
    }
    default: return [ce(mid, -1), pe(mid, -1), ce(up(width), 1), pe(dn(width), 1)]; // iron-fly
  }
}

/** '+1x26000CE' / '-2x25800PE' -> a leg priced from the chain. */
export function parseLegSpec(spec: string, chain: OptionChain): Leg {
  const sign = spec.startsWith("-") ? -1 : 1;
  const body = spec.replace(/^[+-]+/, "");
  const i = body.indexOf("x");
  const lotsText = i >= 0 ? body.slice(0, i) : "1";
  const rest = i >= 0 ? body.slice(i + 1) : body;
  const kind = rest.slice(-2).toUpperCase();
  const strike = Number(rest.slice(0, -2));
  const lots = Number.parseInt(lotsText, 10);
  if ((kind !== "CE" && kind !== "PE") || !Number.isFinite(strike) || !Number.isFinite(lots) || lots < 1) {
    throw new UserError(`cannot read leg ${spec}; use e.g. +1x26000CE`);
  }
  return makeLeg(chain, strike, kind, sign, lots);
}
