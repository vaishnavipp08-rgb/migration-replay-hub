/* eslint-disable @typescript-eslint/no-explicit-any */
// Broker-neutral order ticket. Built only from a fresh risk PASS whose hash matches the sized order.
// Nothing here talks to a broker. The user places the ticket in their own broker app.
import { toTick } from "./plan";
import { TicketError, comma0, f, parseIso, rnd, type J } from "./util";

export const TICKET_MAX_AGE = 600; // seconds between risk PASS and ticket

export function build(plan: J, orders: J, risk: J | null, now: number, tick0?: number): J {
  const tick: number = tick0 || plan.tick || 0.05;
  if (!risk || risk.verdict !== "PASS") throw new TicketError("No risk PASS on file. Run the risk check first.");
  if (risk.order_hash !== orders.hash) throw new TicketError("The order changed since the risk check. Run the risk check again.");
  const age = (now - parseIso(risk.ts)) / 1000;
  if (age > TICKET_MAX_AGE) {
    throw new TicketError(`Risk PASS is ${f(age, 0)}s old (limit ${TICKET_MAX_AGE}s). Size the order and run the risk check again.`);
  }
  const entries: J[] = (orders.legs as J[]).map((l) => ({
    action: l.side, symbol: l.symbol, exchange: orders.exchange ?? "NSE", segment: orders.kind === "equity" ? "EQ" : "FNO",
    product: l.product, order_type: "LIMIT", quantity: l.quantity, lots: l.lots ?? null,
    // off-tick prices are rejected: a buy limit rounds up, a sell limit down
    price: toTick(l.price, tick, l.side === "BUY" ? "up" : "down"), validity: "DAY", security_id: l.security_id ?? "",
  }));

  let exits: J[];
  let oco: string;
  const leg = orders.legs[0];
  if (plan.kind === "equity" || plan.kind === "future" || (plan.kind === "option" && plan.basis === "premium")) {
    const closeSide = leg.side === "BUY" ? "SELL" : "BUY";
    const buffer = Math.max(tick * 10, Math.round((plan.stop * 0.002) / tick) * tick);
    const slLimit = closeSide === "SELL" ? plan.stop - buffer : plan.stop + buffer;
    exits = [
      { action: closeSide, symbol: leg.symbol, order_type: "SL", trigger_price: toTick(plan.stop, tick),
        price: rnd(Math.round(Math.max(slLimit, tick) / tick) * tick), quantity: leg.quantity, product: leg.product,
        note: "stop-loss (SL-limit; SL-M is not allowed for options on NSE)" },
      { action: closeSide, symbol: leg.symbol, order_type: "LIMIT", price: toTick(plan.target, tick), quantity: leg.quantity,
        product: leg.product, note: "target" },
    ];
    oco = "Stop and target are one-cancels-other: when one fills, cancel the other (or use your broker's GTT/OCO/bracket).";
  } else if (plan.kind === "option") {
    exits = [
      { action: "SELL", symbol: leg.symbol, order_type: "MARKET-ON-CONDITION",
        condition: `${plan.symbol} ${plan.side === "long" ? "below" : "above"} ${plan.underlying_stop}`,
        estimated_premium: plan.stop, quantity: leg.quantity, note: "stop on underlying" },
      { action: "SELL", symbol: leg.symbol, order_type: "LIMIT", price: plan.target, quantity: leg.quantity,
        note: `target (underlying ~${plan.underlying_target})` },
    ];
    oco = "Stop is on the underlying: Alerts watches it. Exit the option when the alert fires.";
  } else {
    exits = [
      { action: "CLOSE ALL LEGS", condition: `combined P/L <= Rs ${comma0(orders.stop * orders.units)}`, note: "stop" },
      { action: "CLOSE ALL LEGS", condition: `combined P/L >= Rs ${comma0(orders.target * orders.units)}`, note: "target" },
    ];
    oco = "Exit is on combined P/L: Alerts watches it. Close buy-to-cover legs first, then sell longs, " +
      "so margin is never short. Enter long (hedge) legs before short legs for margin benefit.";
  }
  if (plan.kind === "strategy") {
    const buys = entries.filter((e) => e.action === "BUY");
    entries.splice(0, entries.length, ...buys, ...entries.filter((e) => e.action !== "BUY"));
  }
  return {
    mode: orders.mode, order_hash: orders.hash, symbol: plan.symbol, kind: plan.kind, entries, exits, oco,
    square_off: plan.squareoff ?? null, loss_at_stop: orders.loss_at_stop, profit_at_target: orders.profit_at_target,
    margin: orders.margin, charges: orders.charges,
    confirm: `Type yes to confirm order ${orders.hash}. This records the decision; it does not place the order.`,
  };
}
