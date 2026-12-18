/* eslint-disable @typescript-eslint/no-explicit-any */
// Paper positions: a confirmed ticket becomes a simulated position at the planned prices. It is marked
// against the latest prices and closed at its stop, its target, the square-off time or on request.
// Nothing here reaches a broker. Exits are noticed when the app looks at prices, not tick by tick.
import * as chg from "./charges";
import { at, dateOf, iso, parseIso, rnd, type J } from "./util";

export function open(plan: J, orders: J, now: number): J {
  const strategy = plan.kind === "strategy";
  return {
    id: orders.hash, opened: iso(now), symbol: plan.symbol, kind: plan.kind, side: plan.side ?? null, basis: plan.basis ?? null,
    contract: plan.contract ?? null, underlying_entry: plan.underlying_entry ?? null, units: orders.units, exchange: orders.exchange ?? "NSE",
    legs: (orders.legs as J[]).map((l) => ({ symbol: l.symbol, side: l.side, quantity: l.quantity, price: l.price })),
    stop: strategy ? null : (plan.stop ?? null), target: strategy ? null : (plan.target ?? null),
    underlying_stop: plan.underlying_stop ?? null, underlying_target: plan.underlying_target ?? null,
    stop_pnl: strategy && orders.stop != null ? rnd(orders.stop * orders.units) : null,
    target_pnl: strategy && orders.target != null ? rnd(orders.target * orders.units) : null,
    squareoff: plan.squareoff ?? null, loss_at_stop: orders.loss_at_stop, profit_at_target: orders.profit_at_target,
  };
}

/** Every symbol whose price is needed to mark or exit the position. */
export function symbolsNeeded(positions: J[]): string[] {
  const out = new Set<string>();
  for (const p of positions) {
    for (const l of p.legs as J[]) out.add(l.symbol);
    if (p.basis === "underlying") out.add(p.symbol);
  }
  return [...out];
}

const legSign = (l: J) => (l.side === "BUY" ? 1 : -1);

/** Profit or loss before charges at the given prices; null when a price is missing. */
export function unrealised(pos: J, prices: Record<string, number>): number | null {
  let t = 0;
  for (const l of pos.legs as J[]) {
    const px = prices[l.symbol];
    if (px === undefined) return null;
    t += legSign(l) * (px - l.price) * l.quantity;
  }
  return rnd(t);
}

/** Should the position be closed now, and at what prices? Returns null to leave it open. */
export function exitNow(pos: J, prices: Record<string, number>, now: number): { reason: string; fills: Record<string, number> } | null {
  const marks: Record<string, number> = {};
  let complete = true;
  for (const l of pos.legs as J[]) {
    const px = prices[l.symbol];
    if (px === undefined) complete = false;
    else marks[l.symbol] = px;
  }
  const leg = (pos.legs as J[])[0] as J;
  const linear = pos.kind === "equity" || pos.kind === "future";
  if (pos.basis === "underlying" && pos.underlying_stop != null) {
    const u = prices[pos.symbol];
    if (u !== undefined) {
      const long = pos.side !== "short";
      const stopped = long ? u <= pos.underlying_stop : u >= pos.underlying_stop;
      const reached = pos.underlying_target != null && (long ? u >= pos.underlying_target : u <= pos.underlying_target);
      if (stopped || reached) {
        // shares and futures fill at the planned level; an option fills at its own latest price
        if (linear) return { reason: stopped ? "stop" : "target", fills: { [leg.symbol]: stopped ? pos.stop : pos.target } };
        if (complete) return { reason: stopped ? "stop" : "target", fills: marks };
      }
    }
  } else if (pos.basis === "premium" && pos.stop != null) {
    const px = prices[leg.symbol];
    if (px !== undefined) {
      if (px <= pos.stop) return { reason: "stop", fills: { [leg.symbol]: pos.stop } };
      if (pos.target != null && px >= pos.target) return { reason: "target", fills: { [leg.symbol]: pos.target } };
    }
  } else if (pos.stop_pnl != null && complete) {
    const pnl = unrealised(pos, prices) as number;
    if (pnl <= pos.stop_pnl) return { reason: "stop", fills: marks };
    if (pos.target_pnl != null && pnl >= pos.target_pnl) return { reason: "target", fills: marks };
  }
  if (pos.squareoff && complete && now >= at(dateOf(parseIso(pos.opened)), pos.squareoff)) return { reason: "square-off", fills: marks };
  return null;
}

/** The journal entry for closing the position at `fills` (one price per leg). */
export function close(pos: J, fills: Record<string, number>, reason: string, now: number, cfg: J): J {
  let gross = 0;
  let cost = 0;
  const exits: J[] = [];
  for (const l of pos.legs as J[]) {
    const px = fills[l.symbol] as number;
    gross += legSign(l) * (px - l.price) * l.quantity;
    const seg = pos.kind === "equity" ? "eq_intraday" : /(CE|PE)$/.test(String(l.symbol)) ? "opt" : "fut";
    const [buy, sell] = l.side === "BUY" ? [l.price * l.quantity, px * l.quantity] : [px * l.quantity, l.price * l.quantity];
    cost += chg.compute(seg, buy, sell, pos.exchange ?? "NSE", 2, cfg.brokerage, cfg.charges_override)["total"] as number;
    exits.push({ symbol: l.symbol, side: l.side === "BUY" ? "SELL" : "BUY", quantity: l.quantity, entry: l.price, exit: rnd(px) });
  }
  return { type: "close", ts: iso(now), symbol: pos.symbol, kind: pos.kind, hash: pos.id, mode: "paper", reason,
           opened: pos.opened, gross: rnd(gross), charges: rnd(cost), pnl: rnd(gross - cost), exits,
           note: `paper ${reason}` };
}
