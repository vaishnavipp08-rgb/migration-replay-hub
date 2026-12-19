/* eslint-disable @typescript-eslint/no-explicit-any */
// Historical backtest: the entry timer, stop rules, target rules and charges of the engine run over past
// sessions one day at a time, with the position sized from the max loss the same way an order is sized.
//
// What comes from the original engine: the entry rule (entry.check, completed bars only), the stop and
// target rules (plan), the square-off time, the stop-before-target rule when one bar touches both, and
// the charges. What this module adds on top: money accounting (units from the max loss, an equity curve,
// drawdown and summary figures), a gap rule (a bar that opens beyond the stop fills at its open, not at
// the stop) and optional slippage.
//
// No look-ahead: a session only sees its own bars and earlier ones, the entry is the close of the first
// completed bar beyond the level, and exits are looked for only in bars after that one.
import * as chg from "./charges";
import * as entryMod from "./entry";
import * as ind from "./indicators";
import type { Bar } from "./indicators";
import * as planMod from "./plan";
import { MIN, UserError, at, dateOf, iso, parseHhmm, parseIso, rnd, type J } from "./util";

export const SETUPS: Record<string, { label: string; detail: string; stop_rules: string[] }> = {
  orb: { label: "Opening-range breakout",
         detail: "First completed bar that closes beyond the opening range, before the expiry time. One entry a day.",
         stop_rules: ["or-mid", "or-low", "pct", "atr"] },
  pdh: { label: "Previous-day high / low break",
         detail: "First completed bar that closes beyond yesterday's high or low. One entry a day.",
         stop_rules: ["pct", "atr"] },
};
export const BAR_SIZES = [1, 5, 15];

export interface BacktestArgs {
  symbol: string;
  kind: "equity" | "future";
  setup: string;
  sides: "both" | "long" | "short";
  stop_rule: string;
  target_rule: string;
  bar_minutes: number;
  from: string;
  to: string;
  capital: number;
  max_loss_per_trade: number;
  daily_loss_cap: number;
  leverage_cap: number;
  or_minutes: number;
  entry_expiry: string;
  no_entries_before: string | null;
  squareoff: string;
  lot_size: number;
  costs: boolean;
  slippage_pct: number;
  exchange: string;
  tick: number;
}

/** Checks the settings before any data is fetched; throws a message meant for the user. */
export function validate(a: BacktestArgs): void {
  const setup = SETUPS[a.setup];
  if (!setup) throw new UserError(`strategy must be one of ${Object.keys(SETUPS).join(", ")}`);
  if (a.kind !== "equity" && a.kind !== "future") throw new UserError("trade as must be equity or future");
  if (!["both", "long", "short"].includes(a.sides)) throw new UserError("direction must be both, long or short");
  if (!BAR_SIZES.includes(a.bar_minutes)) throw new UserError(`timeframe must be ${BAR_SIZES.join(", ")} minutes`);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(a.from) || !/^\d{4}-\d{2}-\d{2}$/.test(a.to)) throw new UserError("dates must look like 2026-11-24");
  if (a.from > a.to) throw new UserError("the start date is after the end date");
  for (const [k, v] of [["capital", a.capital], ["max loss per trade", a.max_loss_per_trade], ["daily loss limit", a.daily_loss_cap],
                        ["leverage", a.leverage_cap], ["lot size", a.lot_size]] as [string, number][]) {
    if (!(Number.isFinite(v) && v > 0)) throw new UserError(`${k} must be more than zero`);
  }
  if (!(a.slippage_pct >= 0 && a.slippage_pct <= 1)) throw new UserError("slippage must be between 0 and 1 percent");
  const family = a.stop_rule.split(":")[0] as string;
  if (!setup.stop_rules.includes(family)) {
    throw new UserError(`the ${setup.label} strategy cannot use the stop rule ${a.stop_rule}; use one of ${setup.stop_rules.join(", ")}`);
  }
  if (a.setup === "orb" && (a.or_minutes <= 0 || a.or_minutes % a.bar_minutes)) {
    throw new UserError(`the opening range (${a.or_minutes} min) must be a whole number of ${a.bar_minutes}-minute bars`);
  }
  for (const t of [a.entry_expiry, a.squareoff]) parseHhmm(t);
}

function charges(a: BacktestArgs, cfg: J, side: string, entry: number, exit: number, qty: number): number {
  if (!a.costs) return 0;
  const [buy, sell] = side === "long" ? [entry * qty, exit * qty] : [exit * qty, entry * qty];
  return chg.compute(a.kind === "future" ? "fut" : "eq_intraday", buy, sell, a.exchange, 2, cfg.brokerage, cfg.charges_override)["total"] as number;
}

/** `bars` are intraday bars of `a.bar_minutes`, oldest first. They may start before `a.from` (needed for yesterday's levels). */
export function run(a: BacktestArgs, bars: Bar[], cfg: J = {}): J {
  validate(a);
  const span = a.bar_minutes * MIN;
  const byDay = new Map<string, Bar[]>();
  for (const b of bars) {
    const d = dateOf(b.t);
    let list = byDay.get(d);
    if (!list) byDay.set(d, (list = []));
    list.push(b);
  }
  const all = [...byDay.keys()].sort();
  const days = all.filter((d) => d >= a.from && d <= a.to);
  if (!days.length) throw new UserError(`there is no price history for ${a.symbol} between ${a.from} and ${a.to}`);
  const daily = ind.dailyFromIntraday(bars);
  const sign = (side: string) => (side === "long" ? 1 : -1);
  const slip = a.slippage_pct / 100;
  const budget = Math.min(a.max_loss_per_trade, a.daily_loss_cap);

  let equity = a.capital;
  let peak = equity;
  let maxDd = 0;
  let maxDdPct = 0;
  const trades: J[] = [];
  const curve: J[] = [];
  const skipped: J[] = [];
  let noTrigger = 0;
  let wrongSide = 0;

  for (const day of days) {
    const dayBars = byDay.get(day) as Bar[];
    const point = () => curve.push({ day, equity: rnd(equity), drawdown: rnd(equity - peak) });
    if (equity <= 0) {
      skipped.push({ day, reason: "the capital is used up" });
      point();
      continue;
    }
    let res: J;
    try {
      res = entryMod.check(dayBars, at(day, "15:30"), a.setup, {
        day, or_minutes: a.or_minutes, expire: a.setup === "orb" ? a.entry_expiry : (cfg.entry_cutoff ?? "15:00"),
        no_entries_before: a.no_entries_before, allow_short: a.sides !== "long", bar_minutes: a.bar_minutes,
        prev: a.setup === "pdh" ? ind.prevDayLevels(daily, day) : null,
      });
    } catch (e) {
      if (!(e instanceof UserError)) throw e;
      skipped.push({ day, reason: e.message });
      point();
      continue;
    }
    if (res.state !== "triggered") {
      noTrigger++;
      point();
      continue;
    }
    const side: string = res.side;
    if (a.sides === "short" && side !== "short") {
      wrongSide++;
      point();
      continue;
    }
    const e: number = res.entry;
    const trig = parseIso(res.trigger_time);
    let stop: number;
    let target: number;
    try {
      let atr: number | null = null;
      if (a.stop_rule.startsWith("atr:")) {
        const seen = bars.filter((b) => b.t <= trig).slice(-120);
        const v = ind.atr(seen, 14);
        const last = v[v.length - 1];
        atr = last !== undefined && Number.isFinite(last) ? last : null;
      }
      stop = planMod.stopToTick(planMod.underlyingStop(a.stop_rule, side, e, res.range, atr), side, a.tick);
      target = planMod.toTick(planMod.targetFrom(a.target_rule, side, e, stop), a.tick);
      planMod.checkLevels(side, e, stop, target);
    } catch (err) {
      if (!(err instanceof UserError)) throw err;
      skipped.push({ day, reason: err.message });
      point();
      continue;
    }
    const s = sign(side);
    const entryFill = rnd(e * (1 + s * slip));
    const stopFill = rnd(stop * (1 - s * slip));
    // Risk per unit uses the fills, not the planned levels: slippage widens the distance to the stop.
    const riskUnit = Math.abs(entryFill - stopFill) * a.lot_size;
    let units = Math.floor(budget / riskUnit);
    units = Math.min(units, Math.floor((equity * a.leverage_cap) / (entryFill * a.lot_size)));
    while (units >= 1 && riskUnit * units + charges(a, cfg, side, entryFill, stopFill, units * a.lot_size) > budget) units--;
    if (units < 1) {
      skipped.push({ day, reason: `one ${a.kind === "future" ? "lot" : "share"} risks Rs ${rnd(riskUnit)} at the stop, more than the budget of Rs ${rnd(budget)} or the capital allows` });
      point();
      continue;
    }
    const qty = units * a.lot_size;
    const cut = at(day, a.squareoff);
    const after = dayBars.filter((b) => b.t > trig && b.t < cut);
    let result = "square-off";
    let exit = e;
    let exitTime = trig + span;
    for (const bar of after) {
      const stopHit = side === "long" ? bar.low <= stop : bar.high >= stop;
      if (stopHit) {
        // a bar that opens beyond the stop cannot be filled at the stop
        exit = side === "long" ? Math.min(stop, bar.open) : Math.max(stop, bar.open);
        result = "stop";
        exitTime = bar.t;
        break;
      }
      if (side === "long" ? bar.high >= target : bar.low <= target) {
        exit = target;
        result = "target";
        exitTime = bar.t;
        break;
      }
    }
    if (result === "square-off" && after.length) {
      const last = after[after.length - 1] as Bar;
      exit = last.close;
      exitTime = last.t + span;
    }
    const exitFill = rnd(exit * (1 - s * slip));
    const gross = rnd(s * (exitFill - entryFill) * qty);
    const cost = rnd(charges(a, cfg, side, entryFill, exitFill, qty));
    const net = rnd(gross - cost);
    equity = rnd(equity + net);
    peak = Math.max(peak, equity);
    if (peak - equity > maxDd) {
      maxDd = peak - equity;
      maxDdPct = peak ? ((peak - equity) / peak) * 100 : 0;
    }
    trades.push({
      day, side, entry_time: iso(trig + span), entry: entryFill, stop, target, exit_time: iso(exitTime), exit: exitFill, result,
      quantity: qty, units, gross, charges: cost, net, r: rnd(net / (riskUnit * units)), equity,
    });
    point();
  }

  const wins = trades.filter((t) => t.net > 0);
  const losses = trades.filter((t) => t.net < 0);
  const total = (xs: J[], k: string) => xs.reduce((t, x) => t + Number(x[k]), 0);
  const grossWin = total(wins, "net");
  const grossLoss = Math.abs(total(losses, "net"));
  const netPnl = rnd(equity - a.capital);
  const n = trades.length;
  const first = (byDay.get(days[0] as string) as Bar[])[0] as Bar;
  const lastDay = byDay.get(days[days.length - 1] as string) as Bar[];
  const count = (what: string) => trades.filter((t) => t.result === what).length;
  const notes = [
    "Entries fill at the close of the trigger bar; if one bar touches both the stop and the target, the stop is taken.",
    "A bar that opens beyond the stop is filled at its open. Targets fill at the target price.",
    a.costs ? `Charges use the rates effective ${chg.RATES.effective} (brokerage, STT, exchange, SEBI, stamp duty, GST).` : "Charges were switched off for this run.",
    a.slippage_pct ? `Slippage of ${a.slippage_pct}% was taken off every entry and exit.` : "No slippage was applied.",
    "Past results do not predict future results.",
  ];
  if (a.kind === "future") notes.unshift("Priced on the underlying's own bars: the future usually trades a little above or below them.");
  if ((days[0] as string) > a.from) notes.unshift(`History starts on ${days[0]}, later than the start date asked for (${a.from}).`);
  return {
    config: a,
    period: { asked_from: a.from, asked_to: a.to, first_session: days[0], last_session: days[days.length - 1], sessions: days.length },
    summary: {
      net_pnl: netPnl, net_pct: rnd((netPnl / a.capital) * 100), final_equity: rnd(equity), gross_pnl: rnd(total(trades, "gross")),
      charges: rnd(total(trades, "charges")), trades: n, wins: wins.length, losses: losses.length,
      win_rate: n ? rnd((wins.length / n) * 100, 1) : null,
      avg_win: wins.length ? rnd(grossWin / wins.length) : null, avg_loss: losses.length ? rnd(-grossLoss / losses.length) : null,
      profit_factor: grossLoss ? rnd(grossWin / grossLoss) : null, expectancy: n ? rnd(netPnl / n) : null,
      avg_r: n ? rnd(total(trades, "r") / n, 3) : null, max_drawdown: rnd(maxDd), max_drawdown_pct: rnd(maxDdPct),
      best: n ? Math.max(...trades.map((t) => t.net)) : null, worst: n ? Math.min(...trades.map((t) => t.net)) : null,
      targets: count("target"), stops: count("stop"), squareoffs: count("square-off"),
      sessions: days.length, no_trigger: noTrigger, other_side: wrongSide, skipped: skipped.length,
      buy_hold_pct: rnd(((lastDay[lastDay.length - 1] as Bar).close / first.open - 1) * 100),
    },
    trades, equity: curve, skipped, notes,
  };
}
