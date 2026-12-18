/* eslint-disable @typescript-eslint/no-explicit-any */
// Budget manager: units = floor(max loss / risk per unit), capped by capital and margin, with charges.
import * as chg from "./charges";
import { UserError, comma0, g, iso, rnd, sha256Hex, stableStringify, type J } from "./util";

export async function orderHash(orders: J): Promise<string> {
  const core: J = {};
  for (const k of ["legs", "stop", "target", "units", "loss_at_stop"]) if (k in orders) core[k] = orders[k];
  return (await sha256Hex(stableStringify(core))).slice(0, 16);
}

function legsFor(plan: J, units: number, product: string): J[] {
  if (plan.kind === "equity" || plan.kind === "future") {
    const fut = plan.kind === "future";
    return [{ symbol: plan.contract, side: plan.side === "long" ? "BUY" : "SELL", quantity: fut ? units * plan.lot_size : units,
              lots: fut ? units : null, price: plan.entry, product }];
  }
  return (plan.legs as J[]).map((l) => ({ symbol: l.symbol, side: l.side > 0 ? "BUY" : "SELL", lots: l.lots * units,
    quantity: l.lots * units * plan.lot_size, price: l.premium, product, security_id: l.security_id ?? "" }));
}

/** Charges if the whole position is closed at the stop or the target. */
function roundTripCharges(plan: J, legs: J[], exitKind: "stop" | "target", cfg: J, exchange: string): number {
  const seg = chg.segmentFor(plan.kind !== "strategy" ? plan.kind : "option", legs[0].product);
  let total = 0;
  for (const leg of legs) {
    const q = leg.quantity;
    const entryVal = leg.price * q;
    // strategy: approximate the exit value per leg by the entry premium (charges are dominated by entry)
    const exitPrice = plan.kind === "strategy" ? leg.price : exitKind === "stop" ? plan.stop : plan.target;
    const exitVal = exitPrice * q;
    const [buy, sell] = leg.side === "BUY" ? [entryVal, exitVal] : [exitVal, entryVal];
    total += chg.compute(seg, buy, sell, exchange, 2, cfg.brokerage, cfg.charges_override)["total"] as number;
  }
  return rnd(total);
}

/**
 * Risk and reward per unit measured from the WORSE of the plan's entry and a fresh price. A price that ran toward
 * the target means more risk to the same stop and less reward left, so fewer units. Strategies are not repriced.
 */
export function reprice(plan: J, ltp: number | null): J {
  const risk = Number(plan.risk_per_unit);
  const reward = Number(plan.reward_per_unit);
  const out: J = { risk_per_unit: risk, reward_per_unit: reward, entry_now: null, note: null };
  if (ltp === null || plan.kind === "strategy") return out;
  let sign: number, entry: number, stop: number, target: number;
  if (plan.basis === "underlying") {
    sign = plan.side === "long" ? 1 : -1;
    [entry, stop, target] = [plan.underlying_entry, plan.underlying_stop, plan.underlying_target];
  } else if (plan.basis === "premium") {
    [sign, entry, stop, target] = [1, plan.entry, plan.stop, plan.target];
  } else return out;
  const worse = Math.max(sign * ltp, sign * entry) * sign;
  if (worse === entry) return out;
  out.entry_now = rnd(worse);
  out.risk_per_unit = rnd((risk * Math.abs(worse - stop)) / Math.abs(entry - stop));
  out.reward_per_unit = target !== entry ? rnd((reward * sign * (target - worse)) / Math.abs(target - entry)) : 0;
  out.note = `price moved to ${g(ltp)} since the plan's ${g(entry)}: risk and reward re-measured from ${g(worse)}`;
  return out;
}

function estimateMargin(plan: J, legs: J[], units: number, cfg: J): number {
  if (plan.kind === "equity") return rnd((legs[0].price * legs[0].quantity) / cfg.leverage_cap);
  const debit = legs.reduce((t, l) => t + l.price * l.quantity * (l.side === "BUY" ? 1 : -1), 0);
  const shorts = legs.filter((l) => l.side === "SELL");
  if (!shorts.length) return rnd(Math.max(debit, 0));
  // Rough SPAN-like fallback when the broker margin API is unavailable. Defined risk -> max loss.
  const a = plan.analysis ?? {};
  if (plan.kind === "strategy" && a.max_loss != null) return rnd(Math.abs(a.max_loss) * units);
  const notional = (kind: string) => shorts.filter((l) => String(l.symbol).endsWith(kind))
    .reduce((t, l) => t + plan.underlying_entry * l.quantity, 0);
  const calls = notional("CE");
  const puts = notional("PE");
  const other = shorts.filter((l) => !/(CE|PE)$/.test(String(l.symbol))).reduce((t, l) => t + plan.underlying_entry * l.quantity, 0);
  return rnd(0.07 * (Math.max(calls, puts) + other) + 0.02 * (calls + puts + other));
}

export interface SizeOptions {
  margin_fn?: ((legs: J[]) => Promise<J>) | null;
  available?: number | null;
  quote_ts?: string | null;
  exchange?: string;
  max_loss?: number | null;
  now: number;
  ltp?: number | null;
}

export async function size(plan: J, cfg: J, opts: SizeOptions): Promise<J> {
  const exchange = opts.exchange ?? "NSE";
  const available = opts.available ?? null;
  const maxLoss = Number(opts.max_loss || cfg.max_loss_per_trade);
  const rp = reprice(plan, opts.ltp ?? null);
  const risk: number = rp.risk_per_unit;
  const reward: number = rp.reward_per_unit;
  const notes: string[] = rp.note ? [rp.note] : [];
  if (reward <= 0) {
    throw new UserError(`the price (${g(rp.entry_now)}) is already at or past the target: the move happened. Skip it or make a new plan.`);
  }
  let units = Math.floor(maxLoss / risk);
  const limits: Record<string, number> = { max_loss: units };
  if (units < 1) {
    throw new UserError(`risk per ${plan.unit} is Rs ${comma0(risk)}, above the max loss of Rs ${comma0(maxLoss)}. ` +
      "Tighten the stop, use a spread, or raise the max loss per trade.");
  }
  const product: string = cfg.product_intraday;
  if (plan.kind === "equity") {
    const cap = Math.floor((cfg.capital * cfg.leverage_cap) / plan.entry);
    limits["leverage"] = cap;
    if (units > cap) {
      units = cap;
      notes.push(`capped by leverage ${cfg.leverage_cap}x on capital`);
    }
  }

  let legs = legsFor(plan, units, product);
  let margin: J = null;
  if (opts.margin_fn && plan.kind !== "equity") {
    try {
      margin = await opts.margin_fn(legs);
    } catch (exc) { // margin is advisory here; the risk check enforces availability
      notes.push(`margin API unavailable: ${exc instanceof Error ? exc.message : String(exc)}`);
    }
  }
  if (margin === null) margin = { total: estimateMargin(plan, legs, units, cfg), source: "estimate" };

  if (available !== null && margin.total > available && units > 1) {
    const perUnit = margin.total / units;
    const fit = Math.floor(available / perUnit);
    limits["margin"] = fit;
    if (fit >= 1 && fit < units) {
      units = fit;
      notes.push("reduced to fit available margin");
      legs = legsFor(plan, units, product);
      margin = { total: rnd(perUnit * units), source: `${margin.source ?? ""} (scaled)` };
    }
  }

  // Charges come out of the same max loss: drop units until the loss at the stop, charges included, fits.
  let cStop = roundTripCharges(plan, legs, "stop", cfg, exchange);
  while (units > 1 && risk * units + cStop > maxLoss) {
    const perUnitMargin = margin.total / units;
    units -= 1;
    legs = legsFor(plan, units, product);
    margin = { ...margin, total: rnd(perUnitMargin * units) };
    cStop = roundTripCharges(plan, legs, "stop", cfg, exchange);
    limits["charges"] = units;
  }
  if (risk * units + cStop > maxLoss) {
    throw new UserError(`one ${plan.unit} loses Rs ${comma0(risk * units + cStop)} at the stop including charges, ` +
      `above the max loss of Rs ${comma0(maxLoss)}. Tighten the stop or use a spread.`);
  }
  if ("charges" in limits) notes.push("reduced so the loss at the stop including charges stays within the max loss");
  const cTarget = roundTripCharges(plan, legs, "target", cfg, exchange);
  let decidedBy = "max_loss";
  for (const [k, v] of Object.entries(limits)) if (v < (limits[decidedBy] as number)) decidedBy = k;
  const orders: J = {
    created: iso(opts.now), mode: cfg.mode, kind: plan.kind, symbol: plan.symbol, units, unit: plan.unit, lot_size: plan.lot_size,
    legs, stop: plan.stop ?? plan.stop_pnl ?? null, target: plan.target ?? plan.target_pnl ?? null, basis: plan.basis,
    max_loss_budget: maxLoss, risk_per_unit: risk, reward_per_unit: reward, rr: rnd(reward / risk), entry_now: rp.entry_now,
    limits, decided_by: decidedBy, loss_at_stop: rnd(risk * units + cStop), profit_at_target: rnd(reward * units - cTarget),
    charges: { if_stopped: cStop, if_target: cTarget }, margin, quote_ts: opts.quote_ts ?? null, notes, exchange,
  };
  orders.hash = await orderHash(orders);
  return orders;
}
