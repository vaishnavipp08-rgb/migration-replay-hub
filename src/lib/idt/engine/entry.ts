/* eslint-disable @typescript-eslint/no-explicit-any */
// Entry timer: reports waiting / triggered / expired on completed bars only.
//   * only a completed bar counts; a wick beyond the level is not a trigger
//   * the trigger is the FIRST completed bar that CLOSES beyond the level
//   * no entries on a bar that closes before `no_entries_before` or after `expire`
//   * optional volume check against the opening-range bars' average volume
//   * one trigger per setup per day
import * as ind from "./indicators";
import type { Bar } from "./indicators";
import { MIN, UserError, at, dateOf, f, g, hhmm, iso, rnd, signed, type J } from "./util";

export const BAR_MINUTES = 5;

export interface CheckOptions {
  day?: string;
  or_minutes?: number;
  expire?: string;
  allow_short?: boolean;
  above?: number | null;
  below?: number | null;
  prev?: ind.PrevDay | null;
  bar_minutes?: number;
  no_entries_before?: string | null;
  min_volume_x?: number | null;
}

export function check(df: Bar[], now: number, setup = "orb", opts: CheckOptions = {}): J {
  const day = opts.day ?? dateOf(now);
  const orMinutes = opts.or_minutes ?? 15;
  const expire = opts.expire ?? "11:30";
  const allowShort = opts.allow_short ?? true;
  const barMin = opts.bar_minutes ?? BAR_MINUTES;
  const span = barMin * MIN;
  if (orMinutes <= 0 || orMinutes % barMin) throw new UserError(`or_minutes must be a whole number of ${barMin}-minute bars`);
  const sessionBars = ind.session(df, day);
  let bars = sessionBars.filter((b) => b.t + span <= now);
  const expiry = at(day, expire);
  const earliest = opts.no_entries_before ? at(day, opts.no_entries_before) : null;
  const out: J = { setup, day, as_of: iso(now), bars_closed: bars.length };
  const forming = sessionBars.find((b) => b.t <= now && b.t + span > now);
  if (forming) {
    out.forming = { bar_start: hhmm(forming.t), price: forming.close, closes: hhmm(forming.t + span),
                    note: "still forming; it does not count until it closes" };
  }
  const orStart = at(day, "09:15");
  const orEnd = orStart + orMinutes * MIN;
  const orBars = sessionBars.filter((b) => b.t >= orStart && b.t < orEnd);
  const orVol = orBars.reduce((t, b) => t + b.volume, 0);
  const avgVol = orBars.length && orVol > 0 ? orVol / orBars.length : null;

  let up: number | null;
  let down: number | null;
  if (setup === "orb") {
    const rng = ind.openingRange(df, day, orMinutes);
    if (rng === null || now < orEnd) {
      return { ...out, state: "waiting", detail: `building the ${orMinutes}-minute opening range`, range: rng };
    }
    out.range = rng;
    up = rng.high;
    down = rng.low;
    bars = bars.filter((b) => b.t >= orEnd);
  } else if (setup === "pdh") {
    if (!opts.prev) throw new UserError("pdh setup needs previous-day levels");
    up = opts.prev.high;
    down = opts.prev.low;
    out.levels = opts.prev;
  } else if (setup === "level") {
    if (opts.above == null && opts.below == null) throw new UserError("level setup needs --above and/or --below");
    up = opts.above ?? null;
    down = opts.below ?? null;
  } else {
    throw new UserError(`unknown setup ${setup}`);
  }
  const minVolX = opts.min_volume_x;
  if (minVolX) {
    out.min_volume_x = minVolX;
    if (avgVol === null) out.volume_note = "no volume on this instrument (spot index): the volume check is skipped";
  }

  const thin: string[] = [];
  const lastBar = bars[bars.length - 1];
  for (const bar of bars) {
    const closesAt = bar.t + span;
    if (closesAt > expiry) break;
    if (earliest !== null && closesAt < earliest) continue;
    let side: string | null = null;
    let level = 0;
    if (up !== null && bar.close > up) {
      side = "long";
      level = up;
    } else if (allowShort && down !== null && bar.close < down) {
      side = "short";
      level = down;
    }
    if (side === null) continue;
    const vx = avgVol ? bar.volume / avgVol : null;
    if (minVolX && vx !== null && vx < minVolX) {
      thin.push(`${hhmm(bar.t)} bar closed beyond ${g(level)} on ${f(vx)}x the opening-range volume`);
      continue;
    }
    const last = (lastBar as Bar).close;
    const minutesSince = Math.floor((now - closesAt) / MIN);
    const res: J = {
      ...out, state: "triggered", side, trigger_time: iso(bar.t), trigger_close: iso(closesAt), entry: bar.close,
      trigger_level: level, pct_beyond: rnd((bar.close / level - 1) * 100 * (side === "long" ? 1 : -1)),
      volume_x: vx !== null ? rnd(vx) : null, minutes_since: minutesSince, last,
      detail: `the ${hhmm(bar.t)} bar closed ${f(bar.close)} ${side === "long" ? "above" : "below"} ${f(level)} at ${hhmm(closesAt)}`,
    };
    if (minutesSince > barMin) {
      res.late = `triggered ${minutesSince} minutes ago; the last close is ${f(last)}. A late entry is a ` +
        "different trade: the price, the stop distance and the odds have moved.";
    }
    if (thin.length) res.skipped_thin = thin;
    return res;
  }

  const last = lastBar ? lastBar.close : null;
  if (thin.length) out.skipped_thin = thin;
  const show = (v: number | null) => (v === null ? "—" : g(v));
  if (now >= expiry) {
    return { ...out, state: "expired", last, detail: `no qualifying close beyond ${show(down)} / ${show(up)} by ${expire}` };
  }
  let detail = `watching for a close beyond ${show(down)} / ${show(up)}`;
  if (last !== null) {
    const gaps: string[] = [];
    if (up !== null) gaps.push(`${signed(up - last)} to ${g(up)} (${signed((up / last - 1) * 100)}%)`);
    if (down !== null && allowShort) gaps.push(`${signed(down - last)} to ${g(down)} (${signed((down / last - 1) * 100)}%)`);
    detail = `last close ${f(last)}; ${gaps.join(", ")}`;
  }
  if (earliest !== null && now < earliest) detail += `; no entries before ${opts.no_entries_before}`;
  return { ...out, state: "waiting", last, detail };
}
