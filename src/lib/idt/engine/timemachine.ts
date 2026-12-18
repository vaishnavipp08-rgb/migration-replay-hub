/* eslint-disable @typescript-eslint/no-explicit-any */
// Time Machine: simulate the plan before risking capital.
// 1. Monte Carlo: sessions built by resampling 5-minute bars from the same time of day (plus or minus `window` bars)
//    across the prior full sessions (fixed seed). Each bar keeps its open/high/low/close shape relative to the previous
//    close, so intrabar stop/target touches are modelled. If both are touched in one bar, the stop is assumed first.
// 2. Replay: rerun the same setup rule on each prior session where it fired.
// 3. Verdict: the target's share of the paths that hit a side, against the break-even share 1 / (1 + R).
// Options and strategies are repriced along each path with Black-Scholes at constant IV. Not a prediction.
import * as entryMod from "./entry";
import * as ind from "./indicators";
import type { Bar } from "./indicators";
import * as planMod from "./plan";
import { legsFromDicts, pnlNow } from "./strategy";
import { MIN, UserError, at, dateOf, f, g, hhmm, iso, parseIso, percentileSorted, rnd, signed, type J } from "./util";

export const MIN_SESSIONS = 20; // fewer full prior sessions than this is too thin a pool to be fair
const COIN_FLIP = 0.05; // verdict thresholds, in share points away from break-even
const STRONG = 0.15;
const MANY_NEITHER = 0.4;

function slotList(start: number, end: number, bar = 5): string[] {
  const out: string[] = [];
  for (let t = start; t < end; t += bar * MIN) out.push(hhmm(t));
  return out;
}

/** Per complete session: for each slot, open/high/low/close divided by the previous bar's close. */
function ratios(bars: Bar[], slots: string[], maxSessions: number | null): Float64Array[] {
  const byDay = new Map<string, Map<string, [number, number, number, number]>>();
  for (let i = 1; i < bars.length; i++) {
    const b = bars[i] as Bar;
    const prev = (bars[i - 1] as Bar).close;
    if (!prev) continue;
    const day = dateOf(b.t);
    let m = byDay.get(day);
    if (!m) byDay.set(day, (m = new Map()));
    m.set(hhmm(b.t), [b.open / prev, b.high / prev, b.low / prev, b.close / prev]);
  }
  let out: Float64Array[] = [];
  for (const day of [...byDay.keys()].sort()) {
    const m = byDay.get(day)!;
    const row = new Float64Array(slots.length * 4);
    let complete = true;
    for (let j = 0; j < slots.length; j++) {
      const v = m.get(slots[j] as string);
      if (!v) { complete = false; break; }
      row.set(v, j * 4);
    }
    if (complete) out.push(row);
  }
  if (maxSessions) out = out.slice(-maxSessions);
  if (out.length < MIN_SESSIONS) {
    throw new UserError(`only ${out.length} complete prior sessions to simulate from (need ${MIN_SESSIONS}); ` +
      "fetch more history or check the data");
  }
  return out;
}

/** (gap, share, break_even), or null when nothing hit a side. */
export function lean(pTarget: number, pStop: number, rTarget: number): [number, number, number] | null {
  if (pTarget + pStop <= 0) return null;
  const share = pTarget / (pTarget + pStop);
  const even = 1 / (1 + rTarget);
  return [share - even, share, even];
}

/** One plain line from the numbers, plus notes under it. */
export function verdict(mc: J): J {
  const pt: number = mc.p_target;
  const ps: number = mc.p_stop;
  const r: number = mc.r_at_target || 1;
  const lv = lean(pt, ps, r);
  const until = String(mc.to).slice(11, 16);
  if (lv === null) {
    return { line: `No path reached the target or the stop by ${until}: the price at ${until} decides every one.`, notes: [] };
  }
  const [gap, share, even] = lv;
  const oneR = Math.abs(r - 1) < 0.005;
  const head = Math.abs(gap) < COIN_FLIP ? (oneR ? "Close to a coin flip" : "Close to break-even")
    : Math.abs(gap) < STRONG ? (gap > 0 ? "Leans toward the target" : "Leans toward the stop")
    : gap > 0 ? "Strongly toward the target" : "Strongly toward the stop";
  const odds = `target first ${f(pt * 100, 1)}% vs stop first ${f(ps * 100, 1)}%`;
  const line = oneR ? `${head}: ${odds}.`
    : `${head}: at ${g(r)}R the target has to come first in ${f(even * 100, 0)}% of the paths that hit a side; ` +
      `it did in ${f(share * 100, 0)}% (${odds}).`;
  const notes: string[] = [];
  if (mc.p_flat > MANY_NEITHER) notes.push(`${f(mc.p_flat * 100, 1)}% of the paths hit neither by ${until}; the price at ${until} decides those.`);
  const avg: number | null = mc.expected_r;
  if (Math.abs(gap) >= COIN_FLIP && avg && avg > 0 !== gap > 0) {
    notes.push(`Average R is ${signed(avg, 3)} all the same: the paths that hit neither pull it the other way.`);
  }
  return { line, notes, share_needed: rnd(even, 3), share_got: rnd(share, 3), gap_points: rnd(gap * 100, 1) };
}

/** Small seeded generator (mulberry32) so the same seed gives the same simulation. */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function simulate(plan: J, df5: Bar[], start: number, n = 10000, seed = 42, r = 0.065, window = 2,
                         maxSessions: number | null = null): J {
  const day = dateOf(start);
  const end = at(day, plan.squareoff);
  const slots = slotList(start, end);
  if (!slots.length) {
    throw new UserError(`the simulation starts at ${hhmm(start)}, at or after the square-off ${plan.squareoff}: nothing left to simulate`);
  }
  // Pool: the same time of day plus or minus `window` bars, never the 09:15 bar (it carries the overnight gap).
  const first = Math.min(start, Math.max(at(day, "09:20"), start - 5 * window * MIN));
  const lastEnd = Math.min(end + 5 * window * MIN, at(day, "15:30"));
  const poolSlots = slotList(first, lastEnd);
  const pool = ratios(df5.filter((b) => dateOf(b.t) < day), poolSlots, maxSessions);
  const sessions = pool.length;
  const base = slots.map((s) => poolSlots.indexOf(s));
  const rand = rng(seed);
  const entry: number = plan.underlying_entry;
  const lot: number = plan.lot_size;
  const linear = plan.kind === "equity" || plan.kind === "future";
  const sign = plan.side === "long" ? 1 : -1;
  const legs = linear ? [] : legsFromDicts(plan.legs);
  // Per-unit P/L of the traded position at an underlying price; for options the model P/L at entry is
  // subtracted so each path starts at zero despite bid/ask and model error in the traded premiums.
  const raw = (s: number, moment: number) => (linear ? sign * (s - entry) * lot : pnlNow(legs, s, moment, r, lot));
  const anchor = linear ? 0 : raw(entry, start);
  const value = (s: number, moment: number) => raw(s, moment) - anchor;

  const moments = slots.map((s) => at(day, s) + 5 * MIN);
  const onUnderlying = plan.basis === "underlying";
  const longView = plan.side !== "short";
  const us: number = plan.underlying_stop;
  const ut: number = plan.underlying_target;
  const stopLvl = -plan.risk_per_unit;
  const tgtLvl = plan.reward_per_unit;
  const stopVals = onUnderlying ? moments.map((m) => value(us, m)) : [];
  const tgtVals = onUnderlying ? moments.map((m) => value(ut, m)) : [];

  const pnl = new Float64Array(n);
  const lastPx = new Float64Array(n);
  let nTarget = 0, nStop = 0, nFlat = 0, nGreen = 0;
  for (let p = 0; p < n; p++) {
    let price = entry;
    let outcome = 0;
    let result = 0;
    for (let j = 0; j < slots.length; j++) {
      const jitter = window ? Math.floor(rand() * (2 * window + 1)) - window : 0;
      const col = Math.min(poolSlots.length - 1, Math.max(0, (base[j] as number) + jitter));
      const row = pool[Math.floor(rand() * sessions)] as Float64Array;
      const high = price * (row[col * 4 + 1] as number);
      const low = price * (row[col * 4 + 2] as number);
      if (outcome === 0) {
        let stopHit: boolean, tgtHit: boolean, stopVal: number, tgtVal: number;
        if (onUnderlying) {
          stopHit = longView ? low <= us : high >= us;
          tgtHit = longView ? high >= ut : low <= ut;
          stopVal = stopVals[j] as number;
          tgtVal = tgtVals[j] as number;
        } else {
          const vHi = value(high, moments[j] as number);
          const vLo = value(low, moments[j] as number);
          stopHit = Math.min(vHi, vLo) <= stopLvl;
          tgtHit = Math.max(vHi, vLo) >= tgtLvl;
          stopVal = stopLvl;
          tgtVal = tgtLvl;
        }
        if (stopHit) { outcome = -1; result = stopVal; } else if (tgtHit) { outcome = 1; result = tgtVal; }
      }
      price *= row[col * 4 + 3] as number;
    }
    if (outcome === 0) {
      result = value(price, end);
      nFlat++;
      if (result > 0) nGreen++;
    } else if (outcome === 1) { nTarget++; nGreen++; } else nStop++;
    pnl[p] = result;
    lastPx[p] = price;
  }
  let total = 0;
  for (let p = 0; p < n; p++) total += pnl[p] as number;
  const avg = total / n;
  const sortedPnl = Float64Array.from(pnl).sort();
  const sortedLast = Float64Array.from(lastPx).sort();
  const risk: number = plan.risk_per_unit;
  const mc: J = {
    paths: n, seed, window, sessions_sampled: sessions, bars_per_path: slots.length, from: iso(start), to: iso(end),
    p_target: rnd(nTarget / n, 4), p_stop: rnd(nStop / n, 4), p_flat: rnd(nFlat / n, 4),
    p_green: rnd(nGreen / n, 4), // target first, or still open and in profit at square-off
    r_at_target: risk ? rnd(plan.reward_per_unit / risk, 4) : null,
    underlying_at_squareoff: { median: rnd(percentileSorted(sortedLast, 50)), p5: rnd(percentileSorted(sortedLast, 5)),
                               p95: rnd(percentileSorted(sortedLast, 95)) },
    pnl_per_unit: { mean: rnd(avg), median: rnd(percentileSorted(sortedPnl, 50)), p5: rnd(percentileSorted(sortedPnl, 5)),
                    p95: rnd(percentileSorted(sortedPnl, 95)) },
    expected_r: risk ? rnd(avg / risk, 3) : null,
  };
  mc.verdict = verdict(mc);
  return mc;
}

/** Rerun an ORB plan's rules on prior sessions (underlying-basis plans only). This is what really happened. */
export function replay(plan: J, df5: Bar[], before: string, cfg: J, maxSessions: number | null = null): J {
  if (plan.setup !== "orb" || plan.basis !== "underlying") return { skipped: "replay supports ORB plans with an underlying stop" };
  const trades: J[] = [];
  let days = ind.sessions(df5).filter((d) => d < before);
  if (maxSessions) days = days.slice(-maxSessions);
  for (const day of days) {
    const res = entryMod.check(df5, at(day, "15:29"), "orb", { day, or_minutes: cfg.or_minutes, expire: cfg.entry_expiry,
      no_entries_before: cfg.no_entries_before });
    if (res.state !== "triggered" || res.side !== plan.side) continue;
    const side: string = res.side;
    const e: number = res.entry;
    let stop: number;
    try {
      stop = planMod.stopToTick(planMod.underlyingStop(plan.stop_rule, side, e, res.range), side);
    } catch {
      return { skipped: `stop rule ${plan.stop_rule} cannot be replayed` };
    }
    const tgt = planMod.toTick(planMod.targetFrom(plan.target_rule, side, e, stop));
    const risk = Math.abs(e - stop);
    const trig = parseIso(res.trigger_time);
    const cut = at(day, plan.squareoff);
    const after = df5.filter((b) => b.t > trig && b.t < cut && dateOf(b.t) === day);
    let result = "flat";
    let rMult: number | null = null;
    for (const bar of after) {
      if (side === "long" ? bar.low <= stop : bar.high >= stop) { result = "stop"; rMult = -1; break; }
      if (side === "long" ? bar.high >= tgt : bar.low <= tgt) { result = "target"; rMult = Math.abs(tgt - e) / risk; break; }
    }
    if (rMult === null && after.length && risk) {
      rMult = (((after[after.length - 1] as Bar).close - e) / risk) * (side === "long" ? 1 : -1);
    }
    trades.push({ day, entry: e, result, r: rnd(rMult || 0) });
  }
  const count = (what: string) => trades.filter((t) => t.result === what).length;
  return {
    sessions: days.length, fired: trades.length, target: count("target"), stop: count("stop"), flat: count("flat"),
    win_rate: trades.length ? rnd(trades.filter((t) => t.r > 0).length / trades.length, 3) : null,
    avg_r: trades.length ? rnd(trades.reduce((t, x) => t + x.r, 0) / trades.length, 3) : null, trades,
  };
}
