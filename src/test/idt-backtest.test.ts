/* eslint-disable @typescript-eslint/no-explicit-any */
// The historical backtest, the paper positions and the paper-only safeguards.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FixtureData } from "@/lib/idt/data/fixture";
import { NSE } from "@/lib/idt/data/nse";
import { fillShortGaps, parseChart, ticker } from "@/lib/idt/data/yahoo";
import * as bt from "@/lib/idt/engine/backtest";
import { DEFAULTS } from "@/lib/idt/engine/config";
import type { Bar } from "@/lib/idt/engine/indicators";
import { MemoryStore } from "@/lib/idt/engine/memoryStore";
import * as paper from "@/lib/idt/engine/paper";
import * as risk from "@/lib/idt/engine/risk";
import * as svc from "@/lib/idt/engine/service";
import * as tm from "@/lib/idt/engine/timemachine";
import { DataError, MIN, at, iso } from "@/lib/idt/engine/util";

const ROOT = path.resolve(process.cwd(), "tests/fixtures/data");
const load = async (rel: string) => {
  try {
    return await readFile(path.join(ROOT, rel), "utf8");
  } catch {
    throw new DataError(`demo data missing: ${rel}`);
  }
};
const NOW = at("2026-10-29", "09:45");

function ctx(store = new MemoryStore(), conf: any = { ...DEFAULTS, data_provider: "fixture" }, now = NOW): svc.Ctx {
  return { cfg: conf, now, data: new FixtureData(load), nse: new NSE("test", (f) => load(`nse/${f}`)), store, demo: true,
           dhanEnv: { clientId: "", pin: "", manualToken: "" }, dhanSessions: store };
}

/** One session of 5-minute bars: three opening-range bars 99 to 101, then the bars given as [open, high, low, close]. */
function session(day: string, rest: [number, number, number, number][]): Bar[] {
  const rows: [number, number, number, number][] = [[100, 101, 99, 100], [100, 101, 99, 100], [100, 101, 99, 100], ...rest];
  return rows.map(([open, high, low, close], i) => ({ t: at(day, "09:15") + i * 5 * MIN, open, high, low, close, volume: 1000, oi: 0 }));
}

const base: bt.BacktestArgs = {
  symbol: "TEST", kind: "equity", setup: "orb", sides: "both", stop_rule: "or-mid", target_rule: "1.5R", bar_minutes: 5,
  from: "2026-10-05", to: "2026-10-07", capital: 100000, max_loss_per_trade: 1000, daily_loss_cap: 3000, leverage_cap: 5,
  or_minutes: 15, entry_expiry: "11:30", no_entries_before: "09:30", squareoff: "15:15", lot_size: 1, costs: false,
  slippage_pct: 0, exchange: "NSE", tick: 0.05,
};
const bars = () => [
  // breaks out at 102, stop 100, target 105: the next bar reaches 105.5
  ...session("2026-10-05", [[100, 102.2, 100, 102], [102, 105.5, 101.5, 105]]),
  // breaks out at 102, then gaps down through the stop and opens at 99.5
  ...session("2026-10-06", [[100, 102.2, 100, 102], [99.5, 99.8, 99, 99.2]]),
  // never closes outside the range
  ...session("2026-10-07", [[100, 100.8, 99.5, 100.5], [100.5, 100.9, 99.6, 100]]),
];

describe("backtest", () => {
  it("sizes from the max loss and books the target, a gapped stop and a no-trade day", () => {
    const r = bt.run(base, bars());
    expect(r.trades.map((t: any) => [t.day, t.result, t.quantity, t.entry, t.exit, t.net])).toEqual([
      ["2026-10-05", "target", 500, 102, 105, 1500],
      ["2026-10-06", "stop", 500, 102, 99.5, -1250],
    ]);
    const s = r.summary;
    expect([s.net_pnl, s.net_pct, s.trades, s.win_rate, s.avg_win, s.avg_loss, s.profit_factor, s.expectancy]).toEqual(
      [250, 0.25, 2, 50, 1500, -1250, 1.2, 125]);
    expect([s.max_drawdown, s.final_equity, s.no_trigger, s.sessions]).toEqual([1250, 100250, 1, 3]);
    expect(r.equity.map((p: any) => p.equity)).toEqual([101500, 100250, 100250]);
    expect(r.trades[0].entry_time).toBe("2026-10-05T09:35:00+05:30");
  });

  it("takes charges out of the result and out of the size", () => {
    const r = bt.run({ ...base, costs: true }, bars());
    const t = r.trades[0];
    expect(t.charges).toBeGreaterThan(0);
    expect(t.net).toBe(Math.round((t.gross - t.charges) * 100) / 100);
    expect(t.quantity).toBeLessThan(500); // the loss at the stop, charges included, must fit Rs 1,000
    expect(r.summary.charges).toBeGreaterThan(0);
  });

  it("counts slippage in the risk per unit, so a stopped trade stays inside the max loss", () => {
    const day = session("2026-10-05", [[100, 102.2, 100, 102], [101.8, 102, 99.9, 100]]);
    const r = bt.run({ ...base, to: "2026-10-05", slippage_pct: 0.5 }, day);
    const t = r.trades[0];
    expect(t.result).toBe("stop");
    expect(Math.abs(t.net)).toBeLessThanOrEqual(1000.5);
  });

  it("never lets later days change an earlier day", () => {
    const all = bt.run({ ...base, costs: true }, bars());
    const firstOnly = bt.run({ ...base, costs: true, to: "2026-10-05" }, bars().filter((b) => b.t < at("2026-10-06", "09:15")));
    expect(firstOnly.trades).toEqual([all.trades[0]]);
  });

  it("skips a day when one unit risks more than the budget, and honours long-only", () => {
    const r = bt.run({ ...base, kind: "future", lot_size: 1000 }, bars());
    expect(r.trades.length).toBe(0);
    expect(r.skipped.length).toBe(2);
    const short = bt.run({ ...base, sides: "short" }, bars());
    expect([short.trades.length, short.summary.other_side]).toEqual([0, 2]);
  });

  it("refuses settings that cannot work", () => {
    expect(() => bt.run({ ...base, setup: "pdh" }, bars())).toThrow(/cannot use the stop rule/);
    expect(() => bt.run({ ...base, bar_minutes: 15, or_minutes: 20 }, bars())).toThrow(/whole number/);
    expect(() => bt.run({ ...base, from: "2027-01-01", to: "2027-01-05" }, bars())).toThrow(/no price history/);
  });

  it("agrees with the original engine's replay on the recorded sessions", async () => {
    const c = ctx();
    const df5 = await c.data.candles("NIFTY", 5, "2026-07-21", "2026-10-28");
    const plan = { setup: "orb", basis: "underlying", side: "long", stop_rule: "or-mid", target_rule: "1.5R", squareoff: "15:15" };
    const rep = tm.replay(plan, df5, "2026-10-29", c.cfg);
    const run = bt.run({ ...base, symbol: "NIFTY", kind: "future", from: "2026-07-21", to: "2026-10-28", capital: 1e9,
      max_loss_per_trade: 1e7, daily_loss_cap: 1e7, leverage_cap: 100, lot_size: 65 }, df5, c.cfg);
    const longs = run.trades.filter((t: any) => t.side === "long");
    expect(longs.length).toBeGreaterThan(5);
    const original = new Map<string, any>(rep.trades.map((t: any) => [t.day, t]));
    for (const t of longs) {
      const o = original.get(t.day);
      expect(o, `replay has no trade on ${t.day}`).toBeTruthy();
      expect(t.result === "square-off" ? "flat" : t.result).toBe(o.result);
      expect(t.entry).toBe(o.entry);
    }
    expect(longs.length).toBeLessThanOrEqual(rep.fired);
    expect(longs.length).toBeGreaterThanOrEqual(rep.fired - run.skipped.length);
  });

  it("runs from the app, saves the result and reopens it", async () => {
    const c = ctx();
    const r = await svc.backtestRun(c, { symbol: "reliance", setup: "orb", stop_rule: "or-mid", target_rule: "1.5R",
      from: "2026-08-06", to: "2026-12-31" });
    expect(r.period.last_session).toBe("2026-10-28"); // today's session is still running, so it is left out
    expect(r.source.timing).toBe("demo");
    expect(r.summary.trades).toBeGreaterThan(0);
    expect(r.summary.final_equity).toBe(Math.round((100000 + r.summary.net_pnl) * 100) / 100);
    const list = await c.store.listRuns();
    expect([list.length, list[0].summary.trades]).toEqual([1, r.summary.trades]);
    expect((await c.store.loadRun(r.id)).trades.length).toBe(r.summary.trades);
    await expect(svc.backtestRun(c, { symbol: "NIFTY", kind: "equity", setup: "orb", stop_rule: "or-mid", target_rule: "1R",
      from: "2026-08-06", to: "2026-10-28" })).rejects.toThrow(/index/);
  });
});

describe("paper trading", () => {
  const plan = { symbol: "RELIANCE", kind: "equity", side: "long", basis: "underlying", contract: "RELIANCE", stop: 1482, target: 1498.25,
                 underlying_stop: 1482, underlying_target: 1498.25, squareoff: "15:15" };
  const orders = { hash: "abc", units: 100, exchange: "NSE", legs: [{ symbol: "RELIANCE", side: "BUY", quantity: 100, price: 1488.5 }],
                   loss_at_stop: 700, profit_at_target: 900 };

  it("marks a position and closes it at the stop, the target or the square-off", () => {
    const pos = paper.open(plan, orders, NOW);
    expect(paper.unrealised(pos, { RELIANCE: 1490 })).toBe(150);
    expect(paper.unrealised(pos, {})).toBeNull();
    expect(paper.exitNow(pos, { RELIANCE: 1490 }, NOW)).toBeNull();
    expect(paper.exitNow(pos, { RELIANCE: 1480 }, NOW)).toEqual({ reason: "stop", fills: { RELIANCE: 1482 } });
    expect(paper.exitNow(pos, { RELIANCE: 1500 }, NOW)?.reason).toBe("target");
    expect(paper.exitNow(pos, { RELIANCE: 1490 }, at("2026-10-29", "15:15"))).toEqual({ reason: "square-off", fills: { RELIANCE: 1490 } });
    const closed = paper.close(pos, { RELIANCE: 1482 }, "stop", NOW, DEFAULTS);
    expect(closed.gross).toBe(-650);
    expect(closed.charges).toBeGreaterThan(0);
    expect(closed.pnl).toBe(Math.round((closed.gross - closed.charges) * 100) / 100);
  });

  it("is paper only and starts with the owner's limits", async () => {
    const store = new MemoryStore();
    await store.saveState("config", { mode: "live" });
    const cfg = await svc.loadConfig(store, true);
    expect([cfg.mode, cfg.capital, cfg.max_loss_per_trade, cfg.daily_loss_cap]).toEqual(["paper", 100000, 1000, 3000]);
    await expect(svc.updateConfig(ctx(store, cfg), { mode: "live" })).rejects.toThrow(/not editable/);
    await expect(svc.updateConfig(ctx(store, cfg), { capital: 0 })).rejects.toThrow(/more than zero/);
  });

  it("blocks new entries while the emergency stop is on or too many positions are open", async () => {
    const store = new MemoryStore();
    const c = ctx(store);
    await svc.setHalt(c, true);
    expect((await svc.loadConfig(store, true)).halt).toBe(true);
    const sized = { symbol: "RELIANCE", kind: "equity", hash: "abc", loss_at_stop: 700, legs: [{ price: 1488.5, quantity: 100 }],
                    margin: { total: 1000 }, created: iso(NOW), quote_ts: iso(NOW), rr: 1.5 };
    const verdict = (conf: any, open: number) => risk.check(conf, plan, sized, [], NOW, { ban_list: [], available: 100000, open_positions: open });
    expect(verdict({ ...DEFAULTS, halt: true }, 0).reasons.join(" ")).toMatch(/emergency stop/);
    expect(verdict(DEFAULTS, 3).reasons.join(" ")).toMatch(/max open positions/);
    expect(verdict(DEFAULTS, 0).verdict).toBe("PASS");
  });

  it("closes an open position at the market and books it in the journal", async () => {
    const store = new MemoryStore();
    const c = ctx(store);
    await store.saveState("positions", [paper.open(plan, orders, NOW)]);
    const before = await svc.positions(c);
    const ltp = (await c.data.quote(["RELIANCE"]))["RELIANCE"]!.ltp;
    expect(before.positions[0].unrealised).toBe(Math.round((ltp - 1488.5) * 100 * 100) / 100);
    expect(before.account.equity).toBe(100000 + before.positions[0].unrealised);
    const after = await svc.positionClose(c, "abc");
    expect(after.positions).toEqual([]);
    const last = store.journal[store.journal.length - 1]!;
    expect([last["type"], last["reason"], last["symbol"]]).toEqual(["close", "closed by hand", "RELIANCE"]);
    expect(after.account.realised).toBe(last["pnl"]);
    await expect(svc.positionClose(c, "abc")).rejects.toThrow(/not open/);
  });
});

describe("delayed price feed", () => {
  it("maps symbols and keeps only completed, aligned session bars", () => {
    expect([ticker("NIFTY"), ticker("banknifty"), ticker("SENSEX"), ticker("RELIANCE"), ticker("BSE:TCS")]).toEqual(
      ["^NSEI", "^NSEBANK", "^BSESN", "RELIANCE.NS", "TCS.BO"]);
    expect(() => ticker("NIFTY FUT")).toThrow(/Dhan/);
    const t0 = at("2026-10-29", "09:15") / 1000;
    const payload = { chart: { result: [{ timestamp: [t0, t0 + 300, t0 + 600, t0 + 722], indicators: { quote: [{
      open: [1, 2, null, 4], high: [1, 2, null, 4], low: [1, 2, null, 4], close: [1, 2, null, 4], volume: [0, 0, 0, 0] }] } }] } };
    expect(parseChart(payload, 5).map((b) => b.close)).toEqual([1, 2]);
    const bar = (m: number, close: number) => ({ t: t0 * 1000 + m * MIN, open: close, high: close + 1, low: close - 1, close, volume: 5, oi: 0 });
    const filled = fillShortGaps([bar(0, 10), bar(10, 12), bar(40, 13)], 5);
    expect(filled.map((b) => [(b.t - t0 * 1000) / MIN, b.close, b.high, b.volume])).toEqual(
      [[0, 10, 11, 5], [5, 10, 10, 0], [10, 12, 13, 5], [40, 13, 14, 5]]); // one missing bar is carried forward, a long gap is left alone
  });
});
