/* eslint-disable @typescript-eslint/no-explicit-any */
// Exit planner: stop and target set before entry, for equity, futures, single options or strategies.
// Every plan reduces to risk_per_unit / reward_per_unit in rupees so sizing is uniform:
//   equity unit = 1 share, future/option unit = 1 lot, strategy unit = 1 set of legs.
import * as fno from "./fno";
import { yearsToExpiry } from "./market";
import { analyze, legsFromDicts, pnlNow, type Leg } from "./strategy";
import { UserError, f, g, rnd, type J } from "./util";

export const MIN_RISK_PCT = 0.05; // a stop closer than 0.05% of the price is inside normal noise and the spread
export const TICK = 0.05;

function num(rule: string): number {
  const v = Number(rule.slice(rule.indexOf(":") + 1));
  if (!Number.isFinite(v)) throw new UserError(`cannot read the number in rule ${rule}`);
  return v;
}

/** Rounds a price to the exchange tick. mode: nearest | down | up. */
export function toTick(x: number, tick = TICK, mode: "nearest" | "down" | "up" = "nearest"): number {
  const n0 = x / tick;
  const n = mode === "down" ? Math.floor(n0 + 1e-9) : mode === "up" ? Math.ceil(n0 - 1e-9) : Math.floor(n0 + 0.5);
  return rnd(n * tick);
}

/** A stop rounds AWAY from the entry: down for a long, up for a short. */
export function stopToTick(stop: number, side: string, tick = TICK): number {
  return toTick(stop, tick, side === "long" ? "down" : "up");
}

export function checkLevels(side: string, entry: number, stop: number, target: number, what = "price"): void {
  const sign = side === "long" ? 1 : -1;
  if (sign * (entry - stop) <= 0) {
    throw new UserError(`stop ${g(stop)} is on the wrong side of the entry ${g(entry)} for a ${side}: ` +
      "a long's stop must be below the entry, a short's above");
  }
  if (sign * (target - entry) <= 0) {
    throw new UserError(`target ${g(target)} is not beyond the entry ${g(entry)}: the move already happened. ` +
      "Pick a farther target or skip the trade");
  }
  if (what === "price" && Math.abs(entry - stop) < (entry * MIN_RISK_PCT) / 100) {
    throw new UserError(`stop ${g(stop)} is ${f(Math.abs(entry - stop))} from the entry, under ${MIN_RISK_PCT}% of the ` +
      "price: normal noise and the spread would stop you out. Use a wider stop");
  }
}

function need<T>(value: T | null | undefined, rule: string): T {
  if (value == null) throw new UserError(`stop rule ${rule} needs setup data (check the entry trigger first)`);
  return value;
}

export function underlyingStop(rule: string, side: string, entry: number, rng?: J, atr?: number | null): number {
  const sign = side === "long" ? 1 : -1;
  if (rule === "or-mid") return need(rng, rule).mid;
  if (rule === "or-low") return need(rng, rule)[side === "long" ? "low" : "high"];
  if (rule.startsWith("atr:")) return rnd(entry - sign * num(rule) * need(atr, rule));
  if (rule.startsWith("pct:")) return rnd(entry * (1 - (sign * num(rule)) / 100));
  if (rule.startsWith("price:")) return num(rule);
  throw new UserError(`unknown stop rule ${rule}`);
}

export function targetFrom(rule: string, side: string, entry: number, stop: number): number {
  const sign = side === "long" ? 1 : -1;
  if (rule.toUpperCase().endsWith("R")) {
    const r = Number(rule.slice(0, -1));
    if (!Number.isFinite(r)) throw new UserError(`unknown target rule ${rule}`);
    return rnd(entry + sign * r * Math.abs(entry - stop));
  }
  if (rule.startsWith("pct:")) return rnd(entry * (1 + (sign * num(rule)) / 100));
  if (rule.startsWith("price:")) return num(rule);
  throw new UserError(`unknown target rule ${rule}`);
}

function base(setup: J, kind: string, stopRule: string, targetRule: string, squareoff: string): J {
  return { symbol: setup.symbol, kind, side: setup.side, setup: setup.setup ?? "manual", underlying_entry: setup.entry,
           stop_rule: stopRule, target_rule: targetRule, squareoff, created: null, trigger_time: setup.trigger_time ?? null };
}

function finish(plan: J): J {
  if (plan.risk_per_unit <= 0) throw new UserError("stop is on the wrong side of entry: risk per unit must be positive");
  plan.rr = rnd(plan.reward_per_unit / plan.risk_per_unit);
  return plan;
}

/** Equity or futures. basisOffset shifts index levels to the future's price (future - spot). */
export function linearPlan(setup: J, kind: string, stopRule: string, targetRule: string, squareoff: string,
                           contract: string, lotSize = 1, basisOffset = 0, tick = TICK): J {
  const side: string = setup.side;
  const entry: number = setup.entry;
  const stop = stopToTick(underlyingStop(stopRule, side, entry, setup.range, setup.atr), side, tick);
  const target = toTick(targetFrom(targetRule, side, entry, stop), tick);
  checkLevels(side, entry, stop, target);
  const plan = base(setup, kind, stopRule, targetRule, squareoff);
  Object.assign(plan, {
    basis: "underlying", contract, unit: kind === "equity" ? "share" : "lot", lot_size: lotSize,
    underlying_stop: stop, underlying_target: target, entry: toTick(entry + basisOffset, tick),
    stop: stopToTick(stop + basisOffset, side, tick), target: toTick(target + basisOffset, tick), tick,
  });
  plan.risk_per_unit = rnd(Math.abs(entry - stop) * lotSize);
  plan.reward_per_unit = rnd(Math.abs(target - entry) * lotSize);
  return finish(plan);
}

/** Long CE/PE. Stop either on the underlying (repriced via Black-Scholes) or on premium (premium-pct:N). */
export function optionPlan(setup: J, leg: Leg, lotSize: number, stopRule: string, targetRule: string, squareoff: string,
                           r: number, moment: number): J {
  const plan = base(setup, "option", stopRule, targetRule, squareoff);
  Object.assign(plan, { contract: leg.symbol, unit: "lot", lot_size: lotSize, legs: [{ ...leg }], expiry: leg.expiry, entry: leg.premium });
  if (stopRule.startsWith("premium-pct:")) {
    const stop = toTick(leg.premium * (1 - num(stopRule) / 100), TICK, "down");
    const target = toTick(targetFrom(targetRule, "long", leg.premium, stop));
    checkLevels("long", leg.premium, stop, target, "premium");
    Object.assign(plan, { basis: "premium", stop, target });
  } else {
    const side: string = setup.side;
    const entry: number = setup.entry;
    const uStop = stopToTick(underlyingStop(stopRule, side, entry, setup.range, setup.atr), side);
    const uTarget = toTick(targetFrom(targetRule, side, entry, uStop));
    checkLevels(side, entry, uStop, uTarget);
    const t = yearsToExpiry(leg.expiry, moment);
    const iv = Math.max(leg.iv, 0.01);
    // Anchor the model to the traded premium so the stop/target are offsets from the real fill.
    const modelEntry = fno.bsPrice(entry, leg.strike, t, r, iv, leg.kind);
    const reprice = (s: number) => Math.max(TICK, leg.premium + fno.bsPrice(s, leg.strike, t, r, iv, leg.kind) - modelEntry);
    Object.assign(plan, { basis: "underlying", underlying_stop: uStop, underlying_target: uTarget,
                          stop: toTick(reprice(uStop), TICK, "down"), target: toTick(reprice(uTarget)) });
    if (plan.target <= plan.entry || plan.stop >= plan.entry) {
      throw new UserError("the option barely moves between the stop and the target (deep OTM or near expiry); " +
        "pick a strike nearer the money or stop on premium (premium-pct:N)");
    }
  }
  plan.risk_per_unit = rnd((plan.entry - plan.stop) * lotSize);
  plan.reward_per_unit = rnd((plan.target - plan.entry) * lotSize);
  return finish(plan);
}

/**
 * Multi-leg: stop/target as combined P/L per set, in rupees.
 * stop rules:   maxloss-pct:N, credit-x:N, pnl:-AMOUNT
 * target rules: maxprofit-pct:N, credit-pct:N, NR, pnl:AMOUNT
 */
export function strategyPlan(strat: J, stopRule: string, targetRule: string, squareoff: string, side?: string): J {
  const legs = legsFromDicts(strat.legs);
  const lot = Math.trunc(Number(strat.lot_size));
  const a = analyze(legs, strat.spot, lot);
  const credit = a.premium_type === "credit" ? -a.net_premium : 0;

  let stopPnl: number;
  if (stopRule.startsWith("maxloss-pct:")) {
    if (a.unlimited_loss) throw new UserError("max loss is unlimited; use credit-x:N or pnl:-AMOUNT");
    stopPnl = (a.max_loss * num(stopRule)) / 100;
  } else if (stopRule.startsWith("credit-x:")) {
    if (!credit) throw new UserError("credit-x applies to credit strategies only");
    stopPnl = -credit * num(stopRule);
  } else if (stopRule.startsWith("pnl:")) {
    stopPnl = -Math.abs(num(stopRule));
  } else {
    throw new UserError(`unknown strategy stop rule ${stopRule}`);
  }

  let targetPnl: number;
  if (targetRule.startsWith("maxprofit-pct:")) {
    if (a.unlimited_profit) throw new UserError("max profit is unlimited; use NR or pnl:AMOUNT");
    targetPnl = (a.max_profit * num(targetRule)) / 100;
  } else if (targetRule.startsWith("credit-pct:")) {
    targetPnl = (credit * num(targetRule)) / 100;
  } else if (targetRule.toUpperCase().endsWith("R")) {
    targetPnl = Math.abs(stopPnl) * Number(targetRule.slice(0, -1));
  } else if (targetRule.startsWith("pnl:")) {
    targetPnl = Math.abs(num(targetRule));
  } else {
    throw new UserError(`unknown strategy target rule ${targetRule}`);
  }
  if (!Number.isFinite(targetPnl)) throw new UserError(`unknown strategy target rule ${targetRule}`);

  const setup = { symbol: strat.underlying, side: side ?? strat.view ?? "neutral", entry: strat.spot, setup: strat.name };
  const plan = base(setup, "strategy", stopRule, targetRule, squareoff);
  Object.assign(plan, {
    basis: "pnl", contract: null, unit: "set", lot_size: lot, legs: strat.legs, expiry: strat.expiry, strategy: strat.name,
    entry: a.net_premium, stop_pnl: rnd(stopPnl), target_pnl: rnd(targetPnl), analysis: a,
    risk_per_unit: rnd(Math.abs(stopPnl)), reward_per_unit: rnd(targetPnl),
  });
  return finish(plan);
}

/** Model P/L per unit for an option/strategy plan at a given underlying price. */
export function planPnlNow(plan: J, spot: number, moment: number, r: number): number {
  return pnlNow(legsFromDicts(plan.legs), spot, moment, r, plan.lot_size);
}
