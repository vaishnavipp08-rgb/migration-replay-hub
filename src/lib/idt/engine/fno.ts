/* eslint-disable @typescript-eslint/no-explicit-any */
// Options maths (Black-Scholes, IV, Greeks) and option-chain analytics for Indian F&O.
import { yearsToExpiry } from "./market";
import { rnd, type J } from "./util";

export interface OptionQuote {
  ltp: number;
  iv: number; // percent, as published (e.g. 13.4)
  oi: number;
  prev_oi: number;
  volume: number;
  prev_close: number;
  delta: number;
  gamma: number;
  theta: number;
  vega: number;
  bid: number;
  ask: number;
  security_id: string;
}

export interface ChainRow {
  strike: number;
  ce: OptionQuote | null;
  pe: OptionQuote | null;
}

export interface OptionChain {
  underlying: string;
  expiry: string;
  spot: number;
  rows: ChainRow[];
  ts: number | null;
  /** Where the quotes came from when it is not the broker: "nse" for the exchange website. */
  source?: string;
  /** Set when premiums are model estimates rather than market quotes (no free market feed answered). */
  estimated?: { vol_pct: number; vol_source: string; reason: string };
}

export const oiChange = (q: OptionQuote) => q.oi - q.prev_oi;
export const priceChange = (q: OptionQuote) => (q.prev_close ? q.ltp - q.prev_close : 0);
export const chainRow = (c: OptionChain, strike: number) => c.rows.find((r) => Math.abs(r.strike - strike) < 1e-6) ?? null;
export const strikes = (c: OptionChain) => c.rows.map((r) => r.strike);
export function atm(c: OptionChain): number {
  let best = (c.rows[0] as ChainRow).strike;
  for (const r of c.rows) if (Math.abs(r.strike - c.spot) < Math.abs(best - c.spot)) best = r.strike;
  return best;
}

/** Error function: Taylor series near zero, continued fraction in the tails (about 1e-13 accurate). */
export function erf(x: number): number {
  const a = Math.abs(x);
  if (a < 2.5) {
    let term = a;
    let total = a;
    for (let n = 1; n < 80; n++) {
      term *= (-a * a) / n;
      const add = term / (2 * n + 1);
      total += add;
      if (Math.abs(add) < 1e-17) break;
    }
    return (Math.sign(x) * 2 * total) / Math.sqrt(Math.PI);
  }
  let frac = 0;
  for (let k = 60; k >= 1; k--) frac = k / 2 / (a + frac);
  const erfc = Math.exp(-a * a) / Math.sqrt(Math.PI) / (a + frac);
  return Math.sign(x) * (1 - erfc);
}

export const normCdf = (x: number) => 0.5 * (1 + erf(x / Math.SQRT2));
export const normPdf = (x: number) => Math.exp(-0.5 * x * x) / Math.sqrt(2 * Math.PI);

function d1d2(s: number, k: number, t: number, r: number, sigma: number, q = 0): [number, number] {
  const d1 = (Math.log(s / k) + (r - q + 0.5 * sigma * sigma) * t) / (sigma * Math.sqrt(t));
  return [d1, d1 - sigma * Math.sqrt(t)];
}

export function bsPrice(s: number, k: number, t: number, r: number, sigma: number, kind: string, q = 0): number {
  if (t <= 0 || sigma <= 0) return kind === "CE" ? Math.max(0, s - k) : Math.max(0, k - s);
  const [d1, d2] = d1d2(s, k, t, r, sigma, q);
  if (kind === "CE") return s * Math.exp(-q * t) * normCdf(d1) - k * Math.exp(-r * t) * normCdf(d2);
  return k * Math.exp(-r * t) * normCdf(-d2) - s * Math.exp(-q * t) * normCdf(-d1);
}

export function greeks(s: number, k: number, t0: number, r: number, sigma0: number, kind: string, q = 0) {
  const t = Math.max(t0, 1e-9);
  const sigma = Math.max(sigma0, 1e-6);
  const [d1, d2] = d1d2(s, k, t, r, sigma, q);
  const sqt = Math.sqrt(t);
  const pdf = normPdf(d1);
  const eq = Math.exp(-q * t0);
  const gamma = (eq * pdf) / (s * sigma0 * sqt);
  const vega = (s * eq * pdf * sqt) / 100;
  let delta: number;
  let theta: number;
  if (kind === "CE") {
    delta = eq * normCdf(d1);
    theta = (-s * pdf * sigma0 * eq) / (2 * sqt) - r * k * Math.exp(-r * t0) * normCdf(d2) + q * s * eq * normCdf(d1);
  } else {
    delta = -eq * normCdf(-d1);
    theta = (-s * pdf * sigma0 * eq) / (2 * sqt) + r * k * Math.exp(-r * t0) * normCdf(-d2) - q * s * eq * normCdf(-d1);
  }
  return { delta, gamma, theta: theta / 365, vega };
}

/** Bisection on [0.1%, 500%]; null if the price is outside no-arbitrage bounds. */
export function impliedVol(price: number, s: number, k: number, t: number, r: number, kind: string): number | null {
  const disc = k * Math.exp(-r * t);
  const intrinsic = kind === "CE" ? Math.max(0, s - disc) : Math.max(0, disc - s);
  if (price <= intrinsic + 1e-9 || t <= 0) return null;
  let lo = 0.001;
  let hi = 5.0;
  if (bsPrice(s, k, t, r, hi, kind) < price) return null;
  for (let i = 0; i < 100; i++) {
    const mid = (lo + hi) / 2;
    if (bsPrice(s, k, t, r, mid, kind) > price) hi = mid;
    else lo = mid;
    if (hi - lo < 1e-6) break;
  }
  return (lo + hi) / 2;
}

// --- chain analytics ---------------------------------------------------------------

export function pcr(chain: OptionChain) {
  let ceOi = 0, peOi = 0, ceVol = 0, peVol = 0, ceChg = 0, peChg = 0;
  for (const r of chain.rows) {
    if (r.ce) { ceOi += r.ce.oi; ceVol += r.ce.volume; ceChg += oiChange(r.ce); }
    if (r.pe) { peOi += r.pe.oi; peVol += r.pe.volume; peChg += oiChange(r.pe); }
  }
  return {
    oi: ceOi ? rnd(peOi / ceOi, 3) : null, volume: ceVol ? rnd(peVol / ceVol, 3) : null,
    oi_change: ceChg > 0 ? rnd(peChg / ceChg, 3) : null, ce_oi: ceOi, pe_oi: peOi,
  };
}

/** Expiry price that minimises total intrinsic value paid to option holders. */
export function maxPain(chain: OptionChain): number {
  let best = (chain.rows[0] as ChainRow).strike;
  let bestPain = Infinity;
  for (const x of strikes(chain)) {
    let pain = 0;
    for (const r of chain.rows) {
      if (r.ce) pain += r.ce.oi * Math.max(0, x - r.strike);
      if (r.pe) pain += r.pe.oi * Math.max(0, r.strike - x);
    }
    if (pain < bestPain) { best = x; bestPain = pain; }
  }
  return best;
}

export function buildup(price: number, oi: number): string {
  if (oi > 0) return price > 0 ? "long buildup" : "short buildup";
  if (oi < 0) return price > 0 ? "short covering" : "long unwinding";
  return "neutral";
}

export function oiWalls(chain: OptionChain, n = 3) {
  const withCe = chain.rows.filter((r) => r.ce) as (ChainRow & { ce: OptionQuote })[];
  const withPe = chain.rows.filter((r) => r.pe) as (ChainRow & { pe: OptionQuote })[];
  const top = <T,>(rows: T[], key: (r: T) => number) => [...rows].sort((a, b) => key(b) - key(a)).slice(0, n);
  return {
    resistance: top(withCe, (r) => r.ce.oi).map((r) => ({ strike: r.strike, oi: r.ce.oi, oi_change: oiChange(r.ce) })),
    support: top(withPe, (r) => r.pe.oi).map((r) => ({ strike: r.strike, oi: r.pe.oi, oi_change: oiChange(r.pe) })),
    fresh_call_writing: top(withCe, (r) => oiChange(r.ce)).filter((r) => oiChange(r.ce) > 0)
      .map((r) => ({ strike: r.strike, oi_change: oiChange(r.ce) })),
    fresh_put_writing: top(withPe, (r) => oiChange(r.pe)).filter((r) => oiChange(r.pe) > 0)
      .map((r) => ({ strike: r.strike, oi_change: oiChange(r.pe) })),
  };
}

export function windowRows(chain: OptionChain, each = 10): ChainRow[] {
  let i = 0;
  chain.rows.forEach((r, j) => {
    if (Math.abs(r.strike - chain.spot) < Math.abs((chain.rows[i] as ChainRow).strike - chain.spot)) i = j;
  });
  return chain.rows.slice(Math.max(0, i - each), i + each + 1);
}

function bias(pcrOi: number | null, spot: number, mp: number): string {
  if (pcrOi === null) return "unknown";
  const tone = pcrOi > 1.3 ? "put-heavy (writers defending downside; can turn contrarian-bearish if extreme)"
    : pcrOi < 0.7 ? "call-heavy (writers capping upside)" : "balanced";
  return `${tone}; spot is ${spot > mp ? "above" : "below"} max pain`;
}

export function analyzeChain(chain: OptionChain, r: number, now: number, each = 10): J {
  if (!chain.rows.length) throw new Error("empty option chain");
  const t = yearsToExpiry(chain.expiry, now);
  const atmStrike = atm(chain);
  const row = chainRow(chain, atmStrike);
  const straddle = (row?.ce?.ltp ?? 0) + (row?.pe?.ltp ?? 0);
  const ivs = [row?.ce, row?.pe].filter((x): x is OptionQuote => !!x && !!x.iv).map((x) => x.iv);
  let atmIv: number | null = ivs.length ? ivs.reduce((a, b) => a + b, 0) / ivs.length : null;
  if (!atmIv && row?.ce?.ltp) {
    const iv = impliedVol(row.ce.ltp, chain.spot, atmStrike, t, r, "CE");
    atmIv = iv ? iv * 100 : null;
  }
  const table = windowRows(chain, each).map((rw) => {
    const entry: J = { strike: rw.strike };
    for (const side of ["ce", "pe"] as const) {
      const q = rw[side];
      if (q) {
        entry[side] = { ltp: q.ltp, iv: q.iv, oi: q.oi, oi_change: oiChange(q), volume: q.volume,
                        delta: rnd(q.delta, 3), buildup: buildup(priceChange(q), oiChange(q)) };
      }
    }
    return entry;
  });
  const otmPut = [...chain.rows].reverse().find((rw) => rw.strike <= atmStrike * 0.97 && rw.pe && rw.pe.iv);
  const otmCall = chain.rows.find((rw) => rw.strike >= atmStrike * 1.03 && rw.ce && rw.ce.iv);
  const p = pcr(chain);
  const mp = maxPain(chain);
  return {
    underlying: chain.underlying, expiry: chain.expiry, spot: chain.spot, days_to_expiry: rnd(t * 365), atm: atmStrike,
    atm_iv: atmIv ? rnd(atmIv) : null, atm_straddle: rnd(straddle),
    expected_move: { points: rnd(straddle), range: [rnd(chain.spot - straddle), rnd(chain.spot + straddle)] },
    pcr: p, max_pain: mp, max_pain_distance_pct: rnd((mp / chain.spot - 1) * 100), walls: oiWalls(chain),
    skew: { put_3pct_iv: otmPut?.pe?.iv ?? null, call_3pct_iv: otmCall?.ce?.iv ?? null },
    bias: bias(p.oi, chain.spot, mp), table,
  };
}

/** Fast normal CDF (Abramowitz-Stegun 7.1.26, |error| < 1.5e-7), used where thousands of prices are modelled. */
export function normCdfFast(x: number): number {
  const z = Math.abs(x) / Math.SQRT2;
  const t = 1 / (1 + 0.3275911 * z);
  const poly = t * (0.254829592 + t * (-0.284496736 + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
  const e = 1 - poly * Math.exp(-z * z);
  return 0.5 * (1 + Math.sign(x) * e);
}

export function bsPriceFast(s: number, k: number, t0: number, r: number, sigma: number, kind: string): number {
  const t = Math.max(t0, 1e-9);
  const sq = sigma * Math.sqrt(t);
  const d1 = (Math.log(s / k) + (r + 0.5 * sigma * sigma) * t) / sq;
  const d2 = d1 - sq;
  const disc = k * Math.exp(-r * t);
  if (kind === "CE") return s * normCdfFast(d1) - disc * normCdfFast(d2);
  return disc * normCdfFast(-d2) - s * normCdfFast(-d1);
}
