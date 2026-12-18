/* eslint-disable @typescript-eslint/no-explicit-any */
// The trading rules, checked against the recorded demo session (29 Oct 2026, 09:45 IST).
// Expected values come from the original project's own tests.
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FixtureData } from "@/lib/idt/data/fixture";
import { NSE } from "@/lib/idt/data/nse";
import { DEFAULTS } from "@/lib/idt/engine/config";
import * as entry from "@/lib/idt/engine/entry";
import { MemoryStore } from "@/lib/idt/engine/memoryStore";
import * as plan from "@/lib/idt/engine/plan";
import * as risk from "@/lib/idt/engine/risk";
import * as svc from "@/lib/idt/engine/service";
import * as sizing from "@/lib/idt/engine/sizing";
import { build, makeLeg } from "@/lib/idt/engine/strategy";
import * as ticket from "@/lib/idt/engine/ticket";
import * as timemachine from "@/lib/idt/engine/timemachine";
import { DataError, MIN, at, iso } from "@/lib/idt/engine/util";

const ROOT = path.resolve(process.cwd(), "tests/fixtures/data");
const load = async (rel: string) => {
  try {
    return await readFile(path.join(ROOT, rel), "utf8");
  } catch {
    throw new DataError(`demo data missing: ${rel}`);
  }
};
const DAY = "2026-10-29";
const NOW = at(DAY, "09:45");
const cfg = { ...DEFAULTS, max_loss_per_trade: 3000, data_provider: "fixture" };
const data = () => new FixtureData(load);
const nifty = () => data().candles("NIFTY", 5, "2026-07-21", DAY);
const setup = () => ({ symbol: "NIFTY", side: "long", entry: 25995.0, setup: "orb",
  range: { high: 25985.0, low: 25905.0, mid: 25945.0 }, trigger_time: "2026-10-29T09:35:00+05:30" });
const reliance = () => ({ ...setup(), symbol: "RELIANCE", entry: 1488.5, range: { high: 1487, low: 1477, mid: 1482 } });

async function strat(name = "bull-call-spread", lots = 1, offset = 0, width = 2) {
  const chain = await data().optionChain("NIFTY", "2026-11-03");
  return { name, underlying: "NIFTY", expiry: "2026-11-03", spot: chain.spot, lot_size: 65, view: "long",
           legs: build(name, chain, lots, offset, width) };
}

async function sized(name = "bull-call-spread", offset = 0, width = 4, conf: any = cfg) {
  const p = plan.strategyPlan(await strat(name, 1, offset, width), name.includes("spread") ? "maxloss-pct:50" : "pnl:-2500", "1R", "15:15");
  const o = await sizing.size(p, conf, { quote_ts: iso(NOW), now: NOW, available: 250000 });
  return { p, o };
}

function ctx(store = new MemoryStore(), now = NOW, conf: any = cfg): svc.Ctx {
  return { cfg: conf, now, data: data(), nse: new NSE("test", (f) => load(`nse/${f}`)), store, demo: true,
           dhanEnv: { clientId: "", pin: "", manualToken: "" }, dhanSessions: store };
}

describe("entry timer", () => {
  it("only counts completed bars and triggers on the first close beyond the range", async () => {
    const df = await nifty();
    expect(entry.check(df, at(DAY, "09:25"), "orb").state).toBe("waiting");
    expect(entry.check(df, at(DAY, "09:38"), "orb").state).toBe("waiting"); // 09:35 bar not complete
    const res = entry.check(df, NOW, "orb");
    expect([res.state, res.side, res.entry]).toEqual(["triggered", "long", 25995.0]);
    expect(res.trigger_time.startsWith("2026-10-29T09:35")).toBe(true);
    expect(entry.check(df, at(DAY, "12:00"), "level", { above: 99999 }).state).toBe("expired");
  });
});

describe("exit plan and sizing", () => {
  it("sizes equity from the loss at the stop, capped by leverage", async () => {
    const p = plan.linearPlan(reliance(), "equity", "or-mid", "2R", "15:15", "RELIANCE");
    expect([p.stop, p.target, p.risk_per_unit]).toEqual([1482, 1501.5, 6.5]);
    const o = await sizing.size(p, cfg, { quote_ts: iso(NOW), now: NOW });
    expect(o.units).toBe(335); // 3000 / 6.5 = 461 shares, capped at 100000 * 5x / 1488.5 = 335
    expect(o.legs[0].quantity).toBe(335);
    const small = plan.linearPlan({ ...setup(), symbol: "RELIANCE", entry: 1488.5 }, "equity", "pct:0.1", "1R", "15:15", "RELIANCE");
    const capped = await sizing.size(small, { ...cfg, capital: 20000, leverage_cap: 5 }, { now: NOW });
    expect(capped.units).toBe(Math.floor((20000 * 5) / 1488.5));
    expect(capped.notes[0]).toContain("leverage");
  });

  it("plans a long option from a stop on the underlying", async () => {
    const leg = makeLeg(await data().optionChain("NIFTY", "2026-11-03"), 26000, "CE", 1);
    const p = plan.optionPlan(setup(), leg, 65, "or-mid", "1.5R", "15:15", 0.065, NOW);
    expect([p.underlying_stop, p.underlying_target]).toEqual([25945.0, 26070.0]);
    expect(p.stop).toBeLessThan(p.entry);
    expect(p.entry).toBeLessThan(p.target);
    expect(p.risk_per_unit).toBeCloseTo((p.entry - p.stop) * 65, 2);
  });

  it("applies strategy stop and target rules", async () => {
    const p = plan.strategyPlan(await strat("bull-call-spread", 1, 0, 4), "maxloss-pct:50", "1.5R", "15:15");
    expect(p.stop_pnl).toBeCloseTo(p.analysis.max_loss / 2, 2);
    expect(p.target_pnl).toBeCloseTo(Math.abs(p.stop_pnl) * 1.5, 1);
    const strangle = await strat("short-strangle", 1, 4);
    expect(() => plan.strategyPlan(strangle, "maxloss-pct:50", "1R", "15:15")).toThrow(/unlimited/);
    const credit = plan.strategyPlan(strangle, "credit-x:1", "credit-pct:50", "15:15");
    expect(credit.stop_pnl).toBeCloseTo(credit.analysis.net_premium, 2);
  });

  it("refuses a position whose smallest size loses more than the budget", async () => {
    const p = plan.strategyPlan(await strat("bull-call-spread", 1, 0, 4), "maxloss-pct:100", "1R", "15:15");
    await expect(sizing.size(p, { ...cfg, max_loss_per_trade: 1000 }, { now: NOW })).rejects.toThrow(/above the max loss/);
  });
});

describe("risk manager", () => {
  it("passes a clean order and blocks on time, stale prices, the daily cap and margin", async () => {
    const { p, o } = await sized();
    const ok = risk.check(cfg, p, o, [], NOW, { ban_list: null, available: 250000 });
    expect(ok.reasons).toEqual([]);
    expect(ok.verdict).toBe("PASS");
    const late = risk.check(cfg, p, o, [], at(DAY, "15:05"), { ban_list: null, available: 250000 });
    expect(late.verdict).toBe("BLOCK");
    expect(late.reasons.some((r: string) => r.includes("entry cutoff"))).toBe(true);
    const stale = risk.check(cfg, p, o, [], NOW + 5 * MIN, { ban_list: null, available: 250000 });
    expect(stale.reasons.some((r: string) => r.includes("fresh prices"))).toBe(true);
    const cap = [{ type: "close", ts: iso(NOW), pnl: -2000 }];
    expect(risk.check(cfg, p, o, cap, NOW, { ban_list: null, available: 250000 }).reasons.some((r: string) => r.includes("daily loss cap"))).toBe(true);
    expect(risk.check(cfg, p, o, [], NOW, { ban_list: null, available: 100 }).reasons.some((r: string) => r.includes("margin"))).toBe(true);
  });

  it("blocks naked short options unless they are allowed", async () => {
    const { p, o } = await sized("short-strangle", 4);
    expect(risk.check(cfg, p, o, [], NOW, { ban_list: null, available: 250000 }).reasons.some((r: string) => r.includes("naked"))).toBe(true);
    expect(risk.check({ ...cfg, allow_naked: true }, p, o, [], NOW, { ban_list: null, available: 250000 }).verdict).toBe("PASS");
  });

  it("blocks stock F&O that is on the ban list", () => {
    const p = { symbol: "IDEA", kind: "future", side: "long", stop: 9, legs: [], squareoff: "15:15" };
    const o = { symbol: "IDEA", kind: "future", legs: [], loss_at_stop: 500, hash: "x", margin: { total: 1 }, quote_ts: iso(NOW) };
    expect(risk.check(cfg, p, o, [], NOW, { ban_list: ["IDEA"], available: 1e6 }).reasons.some((r: string) => r.includes("ban"))).toBe(true);
  });
});

describe("order ticket", () => {
  it("needs a fresh risk PASS for exactly this order", async () => {
    const { p, o } = await sized();
    expect(() => ticket.build(p, o, null, NOW)).toThrow();
    const r = risk.check(cfg, p, o, [], NOW, { ban_list: null, available: 250000 });
    expect(() => ticket.build(p, { ...o, hash: "other" }, r, NOW)).toThrow(/changed/);
    expect(() => ticket.build(p, o, r, NOW + 11 * MIN)).toThrow(/old/);
    const t = ticket.build(p, o, r, NOW);
    expect(t.entries[0].action).toBe("BUY"); // hedge/long legs first
    expect(t.order_hash).toBe(o.hash);
  });

  it("writes a stop-loss limit below the trigger for a long", async () => {
    const p = plan.linearPlan(reliance(), "equity", "or-mid", "2R", "15:15", "RELIANCE");
    const o = await sizing.size(p, cfg, { quote_ts: iso(NOW), now: NOW });
    const r = risk.check(cfg, p, o, [], NOW, { ban_list: null, available: 100000 });
    const sl = ticket.build(p, o, r, NOW).exits[0];
    expect([sl.order_type, sl.trigger_price]).toEqual(["SL", 1482]);
    expect(sl.price).toBeLessThan(1482);
  });
});

describe("time machine", () => {
  it("gives the same answer for the same seed and replays real sessions", async () => {
    const p = plan.linearPlan(setup(), "future", "or-mid", "1.5R", "15:15", "NIFTY FUT", 65);
    const df = await nifty();
    const a = timemachine.simulate(p, df, at(DAY, "09:40"), 2000, 1);
    expect(timemachine.simulate(p, df, at(DAY, "09:40"), 2000, 1)).toEqual(a);
    expect(a.p_target + a.p_stop + a.p_flat).toBeCloseTo(1, 3);
    const rep = timemachine.replay(p, df, DAY, { or_minutes: 15, entry_expiry: "11:30" });
    expect(rep.fired).toBeGreaterThan(0);
    expect(rep.trades.every((t: any) => t.r === -1 || t.r === 1.5 || t.result === "flat")).toBe(true);
  });
});

describe("app operations on the demo session", () => {
  it("shows markets and the option chain", async () => {
    const c = ctx();
    const board = (await svc.indexBoard(c)).indices;
    expect(board.NIFTY.orb.state).toBe("triggered");
    expect(Object.keys(board)).toEqual(svc.MAIN_INDICES);
    expect(Object.values(board).filter((e: any) => e.error)).toEqual([]);
    const idx = await svc.indexView(c, "NIFTY", 5, 1, false, true);
    expect(idx.candles[0].o).toBe(25940.0);
    expect(idx.series.ema9.length).toBe(idx.candles.length);
    const chain = await svc.chain(c, "NIFTY");
    expect([chain.max_pain, chain.lot_size]).toEqual([26000, 65]);
  });

  it("runs the whole trade flow: setup, strategy, plan, odds, size, risk, ticket, journal, alerts", async () => {
    const store = new MemoryStore();
    const c = ctx(store);
    expect((await svc.entryCheck(c, "NIFTY", "orb", null, null, true)).state).toBe("triggered");
    const s = await svc.strategy(c, { name: "bull-call-spread", underlying: "NIFTY", width: 4, write: true, curve: true });
    expect(s.curve.x.length).toBe(161);
    expect(s.curve.expiry.length).toBe(161);
    const p = await svc.exitPlan(c, { kind: "strategy", stop: "maxloss-pct:50", target: "1.5R", write: true });
    expect(p.rr).toBe(1.5);
    expect((await svc.timemachine(c, 1000)).monte_carlo.paths).toBe(1000);
    const orders = await svc.size(c, null, true);
    const verdict = await svc.risk(c);
    expect(verdict.reasons).toEqual([]);
    expect((await svc.ticketShow(c)).order_hash).toBe(orders.hash);
    await expect(svc.ticketConfirm(c, "wrong")).rejects.toThrow(/Hash mismatch/);
    expect((await svc.ticketConfirm(c, orders.hash)).confirmed).toBe(orders.hash);
    expect((await svc.status(c)).trades_today).toBe(1);
    expect((await svc.alertsAdd(c, true)).length).toBe(3);
    expect((await svc.journalClose(c, -500, null, null)).pop()!.pnl).toBe(-500);
    expect((await svc.status(c)).realised_today).toBe(-500);
  });

  it("plans a long option and a future from the triggered setup", async () => {
    const c = ctx();
    await svc.entryCheck(c, "NIFTY", "orb", null, null, true);
    const opt = await svc.exitPlan(c, { write: true });
    expect([opt.kind, opt.contract, opt.lot_size]).toEqual(["option", "NIFTY 2026-11-03 26000 CE", 65]);
    const fut = await svc.exitPlan(c, { kind: "future" });
    expect([fut.contract, fut.lot_size, fut.underlying_stop]).toEqual(["NIFTY FUT", 65, 25945]);
    await svc.alertsAdd(c, true);
    const check = await svc.alertsCheck({ ...c, now: at(DAY, "15:20") });
    expect(check.fired.map((a: any) => a.label)).toContain("SQUARE OFF: be flat");
  });

  it("needs a plan before the later steps", async () => {
    await expect(svc.risk(ctx())).rejects.toThrow(/No plan yet/);
  });

  it("only lets the app change the listed settings", async () => {
    const c = ctx();
    expect((await svc.updateConfig(c, { allow_naked: true })).config.allow_naked).toBe(true);
    await expect(svc.updateConfig(c, { data_provider: "x" })).rejects.toThrow(/not editable/);
    await expect(svc.updateConfig(c, { mode: "yolo" })).rejects.toThrow(/paper or live/);
  });

  it("reads the research feeds", async () => {
    const c = ctx();
    expect((await svc.ban(c)).ban_list).toEqual(["RBLBANK", "IDEA"]);
    expect((await svc.news(c, "RELIANCE", 72)).announcements.length).toBeGreaterThan(0);
    expect((await svc.insider(c, "deals")).bulk[0].symbol).toBe("TCS");
    expect((await svc.results(c, "RELIANCE")).quarters.length).toBeGreaterThan(0);
  });

  it("scans the watchlist", async () => {
    const res = await svc.scan(ctx(), "orb", "NIFTY,RELIANCE,TCS");
    expect(res.scanned).toBe(3);
    expect(res.hits.some((h: any) => h.symbol === "NIFTY")).toBe(true);
  });
});
