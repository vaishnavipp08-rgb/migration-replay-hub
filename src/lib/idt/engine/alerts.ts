/* eslint-disable @typescript-eslint/no-explicit-any */
// Price, stop, target, P/L and square-off alerts.
import { legsFromDicts } from "./strategy";
import { at, dateOf, hhmm, iso, rnd, type J } from "./util";

export function newAlert(kind: string, symbol: string | null, op: string | null, value: J, label: string, extra: J = {}): J {
  return { id: crypto.randomUUID().replace(/-/g, "").slice(0, 8), kind, symbol, op, value, label, fired: false, ...extra };
}

export function fromPlan(plan: J): J[] {
  const out: J[] = [];
  const long = plan.side === "long";
  if (plan.basis === "underlying") {
    out.push(newAlert("price", plan.symbol, long ? "<=" : ">=", plan.underlying_stop, "STOP (underlying)"));
    out.push(newAlert("price", plan.symbol, long ? ">=" : "<=", plan.underlying_target, "TARGET (underlying)"));
  } else if (plan.basis === "premium") {
    out.push(newAlert("price", plan.contract, "<=", plan.stop, "STOP (premium)"));
    out.push(newAlert("price", plan.contract, ">=", plan.target, "TARGET (premium)"));
  } else {
    const common = { legs: plan.legs, lot_size: plan.lot_size };
    out.push(newAlert("pnl", null, "<=", plan.stop_pnl, "STOP (combined P/L per set)", common));
    out.push(newAlert("pnl", null, ">=", plan.target_pnl, "TARGET (combined P/L per set)", common));
  }
  out.push(newAlert("time", null, ">=", plan.squareoff ?? "15:15", "SQUARE OFF: be flat"));
  return out;
}

export function symbolsNeeded(alerts: J[]): string[] {
  const syms = new Set<string>();
  for (const a of alerts) {
    if (a.fired) continue;
    if (a.kind === "price") syms.add(a.symbol);
    else if (a.kind === "pnl") for (const l of a.legs) syms.add(l.symbol);
  }
  return [...syms].sort();
}

const cmp = (x: number, op: string, v: number) => (op === "<=" ? x <= v : x >= v);

/** Marks and returns newly fired alerts. prices: symbol -> last traded price. */
export function evaluate(alerts: J[], prices: Record<string, number>, now: number): J[] {
  const fired: J[] = [];
  for (const a of alerts) {
    if (a.fired) continue;
    let hit = false;
    let observed: number | string | null = null;
    if (a.kind === "price" && a.symbol in prices) {
      observed = prices[a.symbol] as number;
      hit = cmp(observed, a.op, Number(a.value));
    } else if (a.kind === "pnl" && a.legs.every((l: J) => l.symbol in prices)) {
      let total = 0;
      for (const l of legsFromDicts(a.legs)) total += l.side * ((prices[l.symbol] as number) - l.premium) * l.lots * a.lot_size;
      observed = total;
      hit = cmp(total, a.op, Number(a.value));
    } else if (a.kind === "time") {
      observed = hhmm(now);
      hit = now >= at(dateOf(now), String(a.value));
    }
    if (hit) {
      Object.assign(a, { fired: true, fired_at: iso(now), observed: typeof observed === "number" ? rnd(observed) : observed });
      fired.push(a);
    }
  }
  return fired;
}
