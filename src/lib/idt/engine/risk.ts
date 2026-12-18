/* eslint-disable @typescript-eslint/no-explicit-any */
// Risk manager: PASS or BLOCK for the sized order. Any failed rule blocks.
import { indexInfo, phase } from "./market";
import { legsFromDicts, nakedLegs } from "./strategy";
import { at, comma0, dateOf, f, g, iso, minutesOfDay, parseHhmm, parseIso, type J } from "./util";

function today(entries: J[], day: string, kind: string): J[] {
  return entries.filter((e) => e.type === kind && String(e.ts ?? "").slice(0, 10) === day);
}

export function check(cfg: J, plan: J, orders: J, journal: J[], now: number,
                      opts: { ban_list: string[] | null; available: number | null; open_positions?: number }): J {
  const checks: J[] = [];
  const rule = (name: string, ok: unknown, detail: string) => checks.push({ rule: name, ok: !!ok, detail });

  const day = dateOf(now);
  const nowMin = minutesOfDay(now);
  const closes = today(journal, day, "close");
  const confirms = today(journal, day, "confirm");
  const realised = closes.reduce((t, e) => t + Number(e.pnl ?? 0), 0);
  const trades = confirms.length;
  // Every entry today uses its full max loss at the stop, win or lose. Realised losses beyond that also count.
  const committed = confirms.reduce((t, e) => t + Number(e.loss_at_stop ?? 0), 0);
  const used = Math.max(committed, -realised);
  const cap = cfg.daily_loss_cap;

  rule("emergency stop", !cfg.halt, cfg.halt ? "the emergency stop is on: no new entries until you switch it off" : "off");
  if (opts.open_positions !== undefined && cfg.max_open_positions) {
    rule("max open positions", opts.open_positions < cfg.max_open_positions,
      `${opts.open_positions} open, limit ${cfg.max_open_positions}`);
  }
  const ph = phase(now, cfg.holidays);
  rule("market open", ph === "open", `phase: ${ph}`);
  if (cfg.no_entries_before) {
    rule("entry window opens", nowMin >= parseHhmm(cfg.no_entries_before),
      `no new entries before ${cfg.no_entries_before} (the opening range is still forming)`);
  }
  rule("entry cutoff", nowMin < parseHhmm(cfg.entry_cutoff), `no new intraday entries after ${cfg.entry_cutoff}`);
  rule("daily loss cap", used + orders.loss_at_stop <= cap,
    `today's entries can lose Rs ${comma0(committed)} at their stops (realised Rs ${comma0(realised)}); this one ` +
    `Rs ${comma0(orders.loss_at_stop)}; cap Rs ${comma0(cap)}`);
  rule("max trades/day", trades < cfg.max_trades_per_day, `${trades} confirmed today, limit ${cfg.max_trades_per_day}`);
  rule("stop defined", plan.stop != null || plan.stop_pnl != null, "every trade needs a stop before entry");
  rule("loss within budget", orders.loss_at_stop <= cfg.max_loss_per_trade + 0.5, // 0.5: paise rounding
    `loss at stop incl. charges Rs ${comma0(orders.loss_at_stop)} vs max Rs ${comma0(cfg.max_loss_per_trade)}`);
  const rr: number | null = orders.rr ?? plan.rr ?? null;
  if (cfg.min_reward_risk && rr !== null) {
    const low = rr < cfg.min_reward_risk - 1e-9;
    rule("reward:risk", !low, low ? `${f(rr)}, under the minimum ${g(cfg.min_reward_risk)}`
      : `${f(rr)} (min ${g(cfg.min_reward_risk)})` + (orders.entry_now ? `, measured from the current price ${g(orders.entry_now)}` : ""));
  }
  rule("order matches plan", orders.symbol === plan.symbol && orders.kind === plan.kind, "the order was sized from the current plan");
  const created = String(orders.created ?? "").slice(0, 10);
  rule("sized today", created === day, `the order was sized on ${created || "an unknown day"}`);
  const openSame = confirms.filter((e) => e.symbol === plan.symbol && e.kind === plan.kind
    && !closes.some((c) => c.symbol === e.symbol && String(c.ts) > String(e.ts)));
  rule("no duplicate", !openSame.length, openSame.length
    ? `${plan.symbol} ${plan.kind} already confirmed today and not closed` : "no open entry on this symbol today");

  if (plan.kind === "equity" && plan.side === "short") rule("shorting allowed", cfg.allow_short, "shorting is switched off in Settings");
  if (plan.kind === "future" && plan.side === "short") rule("shorting allowed", cfg.allow_short, "short futures need shorting switched on");
  if (plan.kind === "equity") {
    const notional = (orders.legs as J[]).reduce((t, l) => t + l.price * l.quantity, 0);
    rule("leverage cap", notional <= cfg.capital * cfg.leverage_cap, `notional Rs ${comma0(notional)} vs ${cfg.leverage_cap}x capital`);
  }

  const legs = legsFromDicts(plan.legs);
  const shorts = legs.filter((l) => l.side < 0 && l.kind !== "FUT");
  if (legs.length) {
    const naked = nakedLegs(legs);
    rule("naked options", cfg.allow_naked || !naked.length, naked.join("; ") || "all short legs covered");
    const cheap = legs.filter((l) => l.kind !== "FUT" && l.premium < cfg.min_premium).map((l) => l.symbol);
    rule("minimum premium", !cheap.length, cheap.length ? `legs under Rs ${cfg.min_premium}: ${cheap.join(", ")}` : "ok");
    if (shorts.length && cfg.block_expiry_day_selling) {
      rule("expiry-day selling", !shorts.some((l) => l.expiry === day), "short options expiring today are blocked");
    }
  }

  if (["future", "option", "strategy"].includes(plan.kind) && indexInfo(plan.symbol) === null) {
    if (opts.ban_list === null) rule("F&O ban list", !cfg.require_ban_check, "ban list unavailable (ban check is required)");
    else rule("F&O ban list", !opts.ban_list.includes(String(plan.symbol).toUpperCase()), `${opts.ban_list.length} securities in ban today`);
  }

  const needed = Number(orders.margin.total);
  if (opts.available === null) rule("margin available", false, "available funds unknown");
  else rule("margin available", needed <= opts.available,
    `needs Rs ${comma0(needed)}, available Rs ${comma0(opts.available)} (${orders.margin.source ?? "None"})`);

  if (orders.quote_ts) {
    const age = (now - parseIso(orders.quote_ts)) / 1000;
    rule("fresh prices", age <= cfg.stale_quote_seconds, `prices are ${f(age, 0)}s old (limit ${cfg.stale_quote_seconds}s); size the order again`);
  } else {
    rule("fresh prices", false, "the order has no quote timestamp; size it again");
  }

  if (plan.squareoff) rule("time to square-off", now < at(day, plan.squareoff), `square-off at ${plan.squareoff}`);

  const failed = checks.filter((c) => !c.ok);
  return { verdict: failed.length ? "BLOCK" : "PASS", reasons: failed.map((c) => `${c.rule}: ${c.detail}`), checks,
           order_hash: orders.hash, ts: iso(now), mode: cfg.mode };
}
