// Technical indicators on OHLCV bars (bar time is epoch milliseconds; days are IST dates).
import { MIN, at, dateOf, iso, rnd } from "./util";

export interface Bar {
  t: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
  oi: number;
}

export function ema(values: number[], n: number): number[] {
  const a = 2 / (n + 1);
  const out: number[] = [];
  let prev = NaN;
  for (const v of values) {
    prev = Number.isNaN(prev) ? v : (1 - a) * prev + a * v;
    out.push(prev);
  }
  return out;
}

export function sma(values: number[], n: number): number[] {
  const out: number[] = [];
  let total = 0;
  values.forEach((v, i) => {
    total += v;
    if (i >= n) total -= values[i - n] as number;
    out.push(i >= n - 1 ? total / n : NaN);
  });
  return out;
}

/** Wilder smoothing that starts at `from` and reports NaN until `n` observations have been seen. */
function wilder(values: number[], n: number, from: number): number[] {
  const a = 1 / n;
  const out: number[] = new Array(values.length).fill(NaN);
  let prev = NaN;
  for (let i = from; i < values.length; i++) {
    const v = values[i] as number;
    prev = i === from ? v : (1 - a) * prev + a * v;
    if (i - from + 1 >= n) out[i] = prev;
  }
  return out;
}

export function rsi(values: number[], n = 14): number[] {
  const gain: number[] = [NaN];
  const loss: number[] = [NaN];
  for (let i = 1; i < values.length; i++) {
    const d = (values[i] as number) - (values[i - 1] as number);
    gain.push(Math.max(d, 0));
    loss.push(Math.max(-d, 0));
  }
  const gs = wilder(gain, n, 1);
  const ls = wilder(loss, n, 1);
  return gs.map((gv, i) => {
    const lv = ls[i] as number;
    if (Number.isNaN(gv)) return NaN;
    return lv === 0 ? 100 : 100 - 100 / (1 + gv / lv);
  });
}

export function atr(bars: Bar[], n = 14): number[] {
  const tr = bars.map((b, i) => {
    const prev = i > 0 ? (bars[i - 1] as Bar).close : NaN;
    const hl = b.high - b.low;
    return Number.isNaN(prev) ? hl : Math.max(hl, Math.abs(b.high - prev), Math.abs(b.low - prev));
  });
  return wilder(tr, n, 0);
}

/** Session VWAP, reset daily. NaN when volume is absent (spot indices have none). */
export function vwap(bars: Bar[]): number[] {
  let any = 0;
  for (const b of bars) any += b.volume;
  if (!bars.length || any === 0) return bars.map(() => NaN);
  let day = "";
  let pv = 0;
  let vol = 0;
  return bars.map((b) => {
    const d = dateOf(b.t);
    if (d !== day) {
      day = d;
      pv = 0;
      vol = 0;
    }
    pv += ((b.high + b.low + b.close) / 3) * b.volume;
    vol += b.volume;
    return vol === 0 ? NaN : pv / vol;
  });
}

export function session(bars: Bar[], day: string): Bar[] {
  return bars.filter((b) => dateOf(b.t) === day);
}

export function sessions(bars: Bar[]): string[] {
  return [...new Set(bars.map((b) => dateOf(b.t)))].sort();
}

export interface Range {
  high: number;
  low: number;
  mid: number;
  width: number;
  end: string;
}

/** High/low of bars starting in [09:15, 09:15 + minutes). */
export function openingRange(bars: Bar[], day: string, minutes = 15): Range | null {
  const start = at(day, "09:15");
  const end = start + minutes * MIN;
  const inside = bars.filter((b) => b.t >= start && b.t < end);
  if (!inside.length) return null;
  const hi = Math.max(...inside.map((b) => b.high));
  const lo = Math.min(...inside.map((b) => b.low));
  return { high: hi, low: lo, mid: rnd((hi + lo) / 2), width: rnd(hi - lo), end: iso(end) };
}

export interface PrevDay {
  date: string;
  high: number;
  low: number;
  close: number;
}

export function prevDayLevels(daily: Bar[], day: string): PrevDay | null {
  const prior = daily.filter((b) => dateOf(b.t) < day);
  const row = prior[prior.length - 1];
  if (!row) return null;
  return { date: dateOf(row.t), high: row.high, low: row.low, close: row.close };
}

/** Central pivot range and classic floor pivots from the previous session. */
export function cpr(high: number, low: number, close: number): Record<string, number> {
  const pivot = (high + low + close) / 3;
  const bc = (high + low) / 2;
  const tc = 2 * pivot - bc;
  const rng = high - low;
  const out: Record<string, number> = {
    pivot, bc: Math.min(bc, tc), tc: Math.max(bc, tc),
    r1: 2 * pivot - low, s1: 2 * pivot - high, r2: pivot + rng, s2: pivot - rng,
    r3: high + 2 * (pivot - low), s3: low - 2 * (high - pivot),
  };
  out["width_pct"] = (((out["tc"] as number) - (out["bc"] as number)) / pivot) * 100;
  return Object.fromEntries(Object.entries(out).map(([k, v]) => [k, rnd(v)]));
}

export function dailyFromIntraday(bars: Bar[]): Bar[] {
  const out: Bar[] = [];
  for (const b of bars) {
    const d = dateOf(b.t);
    const last = out[out.length - 1];
    if (last && dateOf(last.t) === d) {
      last.high = Math.max(last.high, b.high);
      last.low = Math.min(last.low, b.low);
      last.close = b.close;
      last.volume += b.volume;
      last.oi = b.oi;
    } else {
      out.push({ ...b, t: at(d, "09:15") });
    }
  }
  return out;
}
