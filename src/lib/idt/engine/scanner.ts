/* eslint-disable @typescript-eslint/no-explicit-any */
// Chart scanner: opening-range breakouts (intraday) and daily setups on completed daily bars.
//   breakout  last close above every close of the 20 sessions before it
//   flag      pole of 6%+ then a tight 3-8 day flag on lower volume, above EMA20
//   reclaim   the close before was under its 20-day average, the last close is above it
//   oversold  RSI(14, Wilder) under 30
//   bounce    RSI(14) under 30 in the prior two sessions, then a reversal close
// A hit matched a rule. It is not a recommendation.
import * as entryMod from "./entry";
import * as ind from "./indicators";
import type { Bar } from "./indicators";
import { dateOf, f, g, mean, minutesOfDay, rnd, type J } from "./util";

const last = <T,>(xs: T[], back = 1): T => xs[xs.length - back] as T;
const totalVol = (bars: Bar[]) => bars.reduce((t, b) => t + b.volume, 0);

/** Volume so far today vs the average over the same window of prior sessions. */
export function rvol(df5: Bar[], day: string, until: number): number | null {
  if (totalVol(df5) === 0) return null;
  const cut = minutesOfDay(until);
  const win = (d: string) => df5.filter((b) => dateOf(b.t) === d && minutesOfDay(b.t) < cut).reduce((t, b) => t + b.volume, 0);
  const prior = ind.sessions(df5).filter((d) => d < day).slice(-10).map(win);
  const avg = prior.length ? prior.reduce((a, b) => a + b, 0) / prior.length : 0;
  return avg ? rnd(win(day) / avg) : null;
}

export function orb(symbol: string, df5: Bar[], now: number, cfg: J): J | null {
  const res = entryMod.check(df5, now, "orb", { or_minutes: cfg.or_minutes, expire: cfg.entry_expiry,
    no_entries_before: cfg.no_entries_before, min_volume_x: cfg.min_volume_x });
  if (res.state !== "triggered") return null;
  const rng = res.range;
  const sign = res.side === "long" ? 1 : -1;
  return { symbol, setup: "orb", side: res.side, entry: res.entry, trigger_time: res.trigger_time, trigger_close: res.trigger_close,
           minutes_since: res.minutes_since, last: res.last, moved_since_pct: rnd(sign * (res.last / res.entry - 1) * 100),
           pct_beyond: res.pct_beyond, range: rng, range_pct: rnd((rng.width / rng.mid) * 100), rvol: rvol(df5, dateOf(now), now) };
}

function turnoverCr(daily: Bar[]): number {
  return mean(daily.slice(-20).map((b) => b.close * b.volume)) / 1e7;
}

/** Price floor and 20-session average traded value in Rs crore. Indices have no volume. */
export function liquid(daily: Bar[], minPrice: number, minTurnoverCr: number): [boolean, string] {
  if (!daily.length) return [false, "no daily bars"];
  const price = last(daily).close;
  if (totalVol(daily) === 0) return [true, "no volume (index)"];
  const turnover = turnoverCr(daily);
  if (price < minPrice) return [false, `price ${f(price)} under Rs ${g(minPrice)}`];
  if (turnover < minTurnoverCr) return [false, `average traded value Rs ${f(turnover, 1)} cr under Rs ${g(minTurnoverCr)} cr`];
  return [true, `Rs ${f(turnover, 0)} cr a day`];
}

const turnover = (daily: Bar[]) => (totalVol(daily) ? rnd(turnoverCr(daily), 1) : 0);

export function breakout(symbol: string, daily: Bar[], n = 20): J | null {
  if (daily.length < n + 1) return null;
  const prior = Math.max(...daily.slice(-n - 1, -1).map((b) => b.close));
  const bar = last(daily);
  if (bar.close <= prior) return null;
  return { symbol, setup: "breakout", side: "long", close: bar.close, prior_high_close: prior,
           pct_over: rnd((bar.close / prior - 1) * 100), trigger: bar.high, stop_hint: bar.low, turnover_cr: turnover(daily) };
}

export function reclaim(symbol: string, daily: Bar[], n = 20): J | null {
  if (daily.length < n + 1) return null;
  const ma = ind.sma(daily.map((b) => b.close), n);
  const prev = last(daily, 2).close;
  const bar = last(daily);
  if (!(prev < last(ma, 2) && bar.close > last(ma))) return null;
  return { symbol, setup: "reclaim", side: "long", close: bar.close, ma20: rnd(last(ma)), pct_over: rnd((bar.close / last(ma) - 1) * 100),
           trigger: bar.high, stop_hint: bar.low, turnover_cr: turnover(daily) };
}

export function oversold(symbol: string, daily: Bar[], level = 30): J | null {
  if (daily.length < 30) return null;
  const r = ind.rsi(daily.map((b) => b.close), 14);
  if (!(last(r) < level)) return null;
  return { symbol, setup: "oversold", side: "long", rsi: rnd(last(r), 1), close: last(daily).close, turnover_cr: turnover(daily),
           note: "oversold is a condition, not an entry: wait for a bounce or an intraday trigger" };
}

export function bullFlag(symbol: string, daily: Bar[], polePct = 6, maxFlagDays = 8): J | null {
  if (daily.length < 30) return null;
  const closes = daily.map((b) => b.close);
  const ema20 = last(ind.ema(closes, 20));
  for (let days = 3; days <= maxFlagDays; days++) {
    const flag = daily.slice(-days);
    const pole = daily.slice(-days - 6, -days);
    if (pole.length < 6) continue;
    const poleLow = Math.min(...pole.map((b) => b.low));
    const poleGain = (last(pole).close / poleLow - 1) * 100;
    if (poleGain < polePct) continue;
    const poleTop = Math.max(...pole.map((b) => b.high));
    const flagHigh = Math.max(...flag.map((b) => b.high));
    const flagLow = Math.min(...flag.map((b) => b.low));
    const retrace = (poleTop - flagLow) / (poleTop - poleLow);
    const volOk = totalVol(daily) ? mean(flag.map((b) => b.volume)) < mean(pole.map((b) => b.volume)) : true;
    if (retrace <= 0.5 && flagHigh - flagLow <= 0.6 * (poleTop - poleLow) && volOk && last(closes) > ema20) {
      return { symbol, setup: "flag", side: "long", pole_pct: rnd(poleGain, 1), flag_days: days, retrace_pct: rnd(retrace * 100, 1),
               trigger: flagHigh, stop_hint: flagLow, close: last(closes), turnover_cr: turnover(daily) };
    }
  }
  return null;
}

export function oversoldBounce(symbol: string, daily: Bar[], level = 30): J | null {
  if (daily.length < 30) return null;
  const closes = daily.map((b) => b.close);
  const r = ind.rsi(closes, 14);
  const bar = last(daily);
  const prev = last(daily, 2);
  const wasOversold = last(r, 3) < level || last(r, 2) < level;
  const reversal = bar.close > prev.high || (bar.close > bar.open && last(r) > last(r, 2));
  if (!(wasOversold && reversal)) return null;
  return { symbol, setup: "bounce", side: "long", rsi: rnd(last(r), 1), rsi_prev: rnd(last(r, 2), 1), trigger: bar.high,
           stop_hint: Math.min(...daily.slice(-3).map((b) => b.low)), close: bar.close, turnover_cr: turnover(daily),
           above_200sma: daily.length >= 200 ? bar.close > last(ind.sma(closes, 200)) : null };
}

export const DAILY: Record<string, (symbol: string, daily: Bar[]) => J | null> = {
  breakout, flag: bullFlag, reclaim, oversold, bounce: oversoldBounce,
};

/** ORB: higher relative volume first, then the freshest trigger. Daily: most traded first. */
export function rank(results: J[]): J[] {
  const key = (r: J) => [r.rvol || 0, -(r.minutes_since || 0), r.turnover_cr || 0, r.pole_pct || 0, -(r.rsi || 100)];
  return [...results].sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    for (let i = 0; i < ka.length; i++) if (ka[i] !== kb[i]) return (kb[i] as number) - (ka[i] as number);
    return 0;
  });
}
