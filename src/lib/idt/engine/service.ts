/* eslint-disable @typescript-eslint/no-explicit-any */
// The app's operations, shared by every API endpoint. Each returns plain JSON-able data and throws
// DataError / UserError / TicketError with messages meant for the user.
import type { MarketData } from "../data/base";
import * as dhanAuth from "../data/dhanAuth";
import type { NSE } from "../data/nse";
import * as alertsMod from "./alerts";
import * as bt from "./backtest";
import * as chg from "./charges";
import { DEFAULTS, DEFAULT_WATCHLIST, mergeConfig } from "./config";
import * as entryMod from "./entry";
import * as fno from "./fno";
import * as ind from "./indicators";
import type { Bar } from "./indicators";
import { INDICES, indexInfo, phase } from "./market";
import * as paper from "./paper";
import * as planMod from "./plan";
import * as riskMod from "./risk";
import * as scanner from "./scanner";
import * as sizing from "./sizing";
import * as strat from "./strategy";
import * as ticketMod from "./ticket";
import * as tm from "./timemachine";
import { DataError, MIN, TicketError, UserError, addDays, at, dateOf, hhmm, iso, minutesOfDay, parseHhmm, parseIso, rnd,
         signed, type J } from "./util";

export interface Store {
  loadState(name: string): Promise<J | null>;
  saveState(name: string, data: J): Promise<void>;
  stateNames(): Promise<string[]>;
  appendJournal(entry: J): Promise<void>;
  readJournal(): Promise<J[]>;
  /** Saved backtests: newest first, without the full result. */
  listRuns(): Promise<J[]>;
  saveRun(run: { name: string; config: J; summary: J; result: J }): Promise<string>;
  loadRun(id: string): Promise<J | null>;
  deleteRun(id: string): Promise<void>;
}

/** Where prices come from, and how fresh they are. Shown on every screen that shows a price. */
export interface SourceInfo {
  id: "dhan" | "yahoo" | "demo" | "nse" | "model";
  timing: "live" | "delayed" | "demo" | "estimated";
  label: string;
  note: string;
}

export const SOURCES: Record<"dhan" | "yahoo" | "demo", SourceInfo> = {
  dhan: { id: "dhan", timing: "live", label: "Live · Dhan", note: "Live prices from your Dhan account." },
  yahoo: { id: "yahoo", timing: "delayed", label: "Delayed · Yahoo Finance",
           note: "Real exchange prices from Yahoo Finance's free public feed. They can lag the exchange by up to 15 minutes, " +
             "intraday history reaches back about 60 days, a bar the feed leaves out is carried forward from the previous price, " +
             "and there are no broker margins. Option chains come from the NSE website when it answers and are otherwise estimated " +
             "with a pricing model; each option screen says which." },
  demo: { id: "demo", timing: "demo", label: "Demo · recorded session",
          note: "A recorded practice session with the market clock held at 09:45 IST. These are not today's prices." },
};

export interface Ctx {
  cfg: J;
  now: number;
  data: MarketData;
  nse: NSE;
  store: Store;
  demo: boolean;
  source?: SourceInfo;
  dhanEnv: dhanAuth.DhanEnv;
  dhanSessions: dhanAuth.SessionStore;
}

export const MAIN_INDICES = ["NIFTY", "BANKNIFTY", "FINNIFTY", "MIDCPNIFTY", "SENSEX", "INDIAVIX"];

// Settings the app may change.
export const EDITABLE_CONFIG = ["capital", "max_loss_per_trade", "daily_loss_cap", "max_trades_per_day", "max_open_positions",
  "leverage_cap", "or_minutes", "entry_expiry", "entry_cutoff", "squareoff", "allow_short", "allow_naked",
  "block_expiry_day_selling", "min_premium", "stale_quote_seconds", "require_ban_check", "data_source", "halt"].sort();
const NUMERIC = ["capital", "max_loss_per_trade", "daily_loss_cap", "max_trades_per_day", "max_open_positions", "leverage_cap", "or_minutes",
  "min_premium", "stale_quote_seconds"];
const TIMES = ["entry_expiry", "entry_cutoff", "squareoff"];
const FLAGS = ["allow_short", "allow_naked", "block_expiry_day_selling", "require_ban_check", "halt"];
const POSITIVE = ["capital", "max_loss_per_trade", "daily_loss_cap", "max_trades_per_day", "max_open_positions", "leverage_cap", "or_minutes"];

export async function loadConfig(store: Store, demo: boolean): Promise<J> {
  const cfg = mergeConfig(DEFAULTS, (await store.loadState("config")) ?? {});
  cfg.data_provider = demo ? "fixture" : "dhan";
  cfg.mode = "paper"; // paper trading only: nothing saved can switch this
  return cfg;
}

export const sourceOf = (ctx: Ctx): SourceInfo => ctx.source ?? SOURCES[ctx.demo ? "demo" : "dhan"];

const isUserError = (e: unknown) => e instanceof UserError;
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

function intraday(data: MarketData, symbol: string, day: string, sessionsBack = 10, interval: number | string = 5): Promise<Bar[]> {
  return data.candles(symbol, interval, addDays(day, -(Math.trunc(sessionsBack * 1.6) + 4)), day);
}

function daily(data: MarketData, symbol: string, day: string, days = 400): Promise<Bar[]> {
  return data.candles(symbol, "D", addDays(day, -days), day);
}

export async function pickExpiry(data: MarketData, underlying: string, wanted: string | null | undefined, today: string): Promise<string> {
  const expiries = (await data.expiries(underlying)).filter((e) => e >= today);
  if (!expiries.length) throw new DataError(`No upcoming expiries for ${underlying}`);
  const first = expiries[0] as string;
  if (!wanted || wanted === "near") return first;
  if (wanted === "next") return expiries[Math.min(1, expiries.length - 1)] as string;
  if (wanted === "monthly") return expiries.filter((e) => e.slice(5, 7) === first.slice(5, 7)).pop() as string;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(wanted)) throw new UserError(`expiry must be a date like 2026-11-24, not ${wanted}`);
  return wanted;
}

async function planOrDie(store: Store): Promise<J> {
  const p = await store.loadState("plan");
  if (!p) throw new DataError("No plan yet. Save a plan in the Trade screen first.");
  return p;
}

async function available(ctx: Ctx): Promise<number | null> {
  // Paper trading only: the simulated capital is the buying power. Broker funds are never used.
  return Number(ctx.cfg.capital);
}

// --- workspace -------------------------------------------------------------------------

export async function dhanStatus(ctx: Ctx): Promise<J> {
  return dhanAuth.status(ctx.dhanEnv, await ctx.dhanSessions.load(), ctx.now);
}

export async function status(ctx: Ctx): Promise<J> {
  const { cfg, now } = ctx;
  const journal = await ctx.store.readJournal();
  const today = dateOf(now);
  const onDay = (e: J, type: string) => e.type === type && String(e.ts).slice(0, 10) === today;
  const limits: J = {};
  for (const k of ["capital", "max_loss_per_trade", "daily_loss_cap", "max_trades_per_day", "max_open_positions", "allow_short",
                   "allow_naked"]) limits[k] = cfg[k];
  const open: J[] = (await ctx.store.loadState("positions")) ?? [];
  return {
    source: sourceOf(ctx), halt: !!cfg.halt, open_positions: open.length,
    now: iso(now), phase: phase(now, cfg.holidays), mode: cfg.mode, data_provider: cfg.data_provider,
    trades_today: journal.filter((e) => onDay(e, "confirm")).length,
    realised_today: journal.filter((e) => onDay(e, "close")).reduce((t, e) => t + Number(e.pnl ?? 0), 0),
    limits, files: (await ctx.store.stateNames()).map((n) => `${n}.json`).sort(),
    dhan: cfg.data_provider === "dhan" ? await dhanStatus(ctx) : null, demo: ctx.demo,
  };
}

export function getConfig(cfg: J): J {
  const config: J = {};
  for (const k of EDITABLE_CONFIG) config[k] = cfg[k];
  return { config, editable: EDITABLE_CONFIG, data_provider: cfg.data_provider };
}

export async function updateConfig(ctx: Ctx, changes: J): Promise<J> {
  if (!changes || typeof changes !== "object" || Array.isArray(changes)) throw new UserError("send the settings to change as an object");
  const bad = Object.keys(changes).filter((k) => !EDITABLE_CONFIG.includes(k)).sort();
  if (bad.length) throw new UserError(`not editable from the app: ${bad.join(", ")}`);
  for (const [k, v] of Object.entries(changes)) {
    if (k === "data_source" && v !== "auto" && v !== "demo") throw new UserError("data source must be auto or demo");
    if (POSITIVE.includes(k) && !(typeof v === "number" && v > 0)) throw new UserError(`${k} must be more than zero`);
    if (NUMERIC.includes(k) && !(typeof v === "number" && Number.isFinite(v) && v >= 0)) throw new UserError(`${k} must be a number`);
    if (TIMES.includes(k) && !(typeof v === "string" && /^([01]\d|2[0-3]):[0-5]\d$/.test(v))) throw new UserError(`${k} must be a time like 15:15`);
    if (FLAGS.includes(k) && typeof v !== "boolean") throw new UserError(`${k} must be on or off`);
  }
  const current = (await ctx.store.loadState("config")) ?? {};
  await ctx.store.saveState("config", { ...current, ...changes });
  return getConfig(await loadConfig(ctx.store, ctx.demo));
}

// --- Dhan session ---------------------------------------------------------------------

export function dhanLogin(ctx: Ctx, totp: string): Promise<J> {
  return dhanAuth.login(ctx.dhanEnv, ctx.dhanSessions, totp, ctx.now);
}

export async function dhanLogout(ctx: Ctx): Promise<J> {
  await ctx.dhanSessions.save(null);
  return dhanAuth.status(ctx.dhanEnv, null, ctx.now);
}

// --- markets ---------------------------------------------------------------------------

const series = (xs: number[]) => xs.map((v) => (Number.isFinite(v) ? rnd(v) : null));

export async function indexView(ctx: Ctx, symbol0: string, interval = 5, days = 2, future = false, candles = false): Promise<J> {
  const { cfg, now, data } = ctx;
  const symbol = symbol0.toUpperCase();
  const traded = future ? `${symbol} FUT` : symbol;
  const df = (await intraday(data, traded, dateOf(now), Math.max(days, 10), interval)).filter((b) => b.t < now);
  const lastBar = df[df.length - 1];
  if (!lastBar) throw new DataError(`No intraday data for ${traded}`);
  const lastDay = dateOf(lastBar.t);
  const dly = await daily(data, traded, lastDay, 60);
  const prev = ind.prevDayLevels(dly, lastDay) ?? ind.prevDayLevels(ind.dailyFromIntraday(df), lastDay);
  const rng = ind.openingRange(df, lastDay, cfg.or_minutes);
  const piv: J = prev ? ind.cpr(prev.high, prev.low, prev.close) : {};
  const closes = df.map((b) => b.close);
  const ema9 = ind.ema(closes, 9);
  const ema21 = ind.ema(closes, 21);
  const vwap = ind.vwap(df);
  const today = ind.session(df, lastDay);
  const last = lastBar.close;
  const orb = entryMod.check(df, dateOf(now) === lastDay ? now : at(lastDay, "15:30"), "orb",
    { day: lastDay, or_minutes: cfg.or_minutes, expire: cfg.entry_expiry });
  const e9 = ema9[ema9.length - 1] as number;
  const e21 = ema21[ema21.length - 1] as number;
  const lastVwap = vwap[vwap.length - 1] as number;
  const out: J = {
    symbol: traded, as_of: iso(lastBar.t), last, change_pct: prev ? rnd((last / prev.close - 1) * 100) : null,
    day: { open: (today[0] as Bar).open, high: Math.max(...today.map((b) => b.high)), low: Math.min(...today.map((b) => b.low)) },
    opening_range: rng,
    orb: { state: orb.state ?? null, side: orb.side ?? null, trigger_time: orb.trigger_time ?? null, entry: orb.entry ?? null,
           detail: orb.detail ?? null },
    prev_day: prev, cpr: piv,
    cpr_read: prev ? `${piv.width_pct < 0.25 ? "narrow CPR: trending day more likely"
      : piv.width_pct > 0.6 ? "wide CPR: range day more likely" : "normal CPR"}; price ${
      last > piv.tc ? "above" : last < piv.bc ? "below" : "inside"} CPR` : null,
    ema: { ema9: rnd(e9), ema21: rnd(e21), trend: e9 > e21 && last > e21 ? "up" : e9 < e21 && last < e21 ? "down" : "mixed" },
    vwap: Number.isFinite(lastVwap) ? rnd(lastVwap) : null,
  };
  if (out.vwap === null && indexInfo(symbol) && !future) {
    out.vwap_note = "spot indices have no volume; switch to the near-month future for VWAP";
  }
  out.source = sourceOf(ctx);
  if (candles) {
    const sessions = ind.sessions(df);
    const from = sessions[sessions.length - Math.min(Math.max(days, 1), sessions.length)] as string;
    const start = df.findIndex((b) => dateOf(b.t) >= from);
    out.candles = df.slice(start).map((b) => ({ t: Math.trunc(b.t / 1000), o: b.open, h: b.high, l: b.low, c: b.close, v: b.volume }));
    out.series = { ema9: series(ema9.slice(start)), ema21: series(ema21.slice(start)), vwap: series(vwap.slice(start)) };
  }
  return out;
}

export async function indexBoard(ctx: Ctx): Promise<J> {
  const one = async (sym: string): Promise<J> => {
    try {
      const v = await indexView(ctx, sym, 5, 1);
      return { last: v.last, change_pct: v.change_pct, orb: v.orb, ema: v.ema, cpr_read: v.cpr_read, day: v.day, as_of: v.as_of };
    } catch (e) {
      if (!isUserError(e)) throw e;
      return { error: message(e) };
    }
  };
  const board: J = {};
  if (ctx.data.parallel) {
    const rows = await Promise.all(MAIN_INDICES.map(one));
    MAIN_INDICES.forEach((sym, i) => { board[sym] = rows[i]; });
  } else {
    for (const sym of MAIN_INDICES) board[sym] = await one(sym);
  }
  const stamps = Object.values(board).map((b: J) => b.as_of).filter(Boolean).sort();
  return { as_of: iso(ctx.now), prices_as_of: stamps[stamps.length - 1] ?? null, source: sourceOf(ctx), indices: board };
}

/** Says where an option chain's premiums came from. An estimated chain is never described as market data. */
export function chainSource(ctx: Ctx, ch: fno.OptionChain): SourceInfo {
  if (ch.estimated) {
    return { id: "model", timing: "estimated", label: "Estimated · pricing model",
             note: `These premiums are NOT market quotes. They are calculated with the Black-Scholes model from the delayed ${ch.underlying} price ` +
               `and ${ch.estimated.vol_source} (${ch.estimated.vol_pct}%), the same for every strike, so real premiums will differ, most of all ` +
               "far from the current price. Strikes, expiries and lot sizes are the exchange's real contract list. Open interest, PCR and max pain " +
               `are not available. Used because ${ch.estimated.reason}.` };
  }
  if (ch.source === "nse") {
    return { id: "nse", timing: "delayed", label: "Delayed · NSE website",
             note: "Premiums, implied volatility and open interest as published on the NSE website; they can lag the exchange by a few minutes. " +
               "Greeks are calculated from the published implied volatility." };
  }
  return sourceOf(ctx);
}

export async function expiries(ctx: Ctx, underlying: string): Promise<J> {
  return { underlying: underlying.toUpperCase(), expiries: await ctx.data.expiries(underlying) };
}

export async function chain(ctx: Ctx, underlying: string, expiry?: string | null, strikes = 10): Promise<J> {
  const exp = await pickExpiry(ctx.data, underlying, expiry, dateOf(ctx.now));
  const ch = await ctx.data.optionChain(underlying, exp);
  if (!ch.rows.length) throw new DataError(`No option chain for ${underlying} ${exp}`);
  const analysis = fno.analyzeChain(ch, ctx.cfg.risk_free_rate, ctx.now, strikes);
  analysis.lot_size = await ctx.data.instruments.lotSize(ch.underlying);
  analysis.source = chainSource(ctx, ch);
  if (ch.estimated) {
    // No market open interest behind an estimated chain: leave those figures empty instead of showing zeros.
    analysis.estimated = ch.estimated;
    analysis.pcr = { oi: null, volume: null, oi_change: null, ce_oi: 0, pe_oi: 0 };
    analysis.max_pain = null;
    analysis.max_pain_distance_pct = null;
    analysis.walls = { resistance: [], support: [], fresh_call_writing: [], fresh_put_writing: [] };
    analysis.bias = "not available without market open interest";
  }
  await ctx.store.saveState("chain", analysis);
  return analysis;
}

// --- strategy & trade flow ---------------------------------------------------------------

export function viewOf(name: string): string {
  if (["long-call", "bull-call-spread", "bull-put-spread", "short-put"].includes(name)) return "long";
  if (["long-put", "bear-put-spread", "bear-call-spread", "short-call"].includes(name)) return "short";
  return "neutral";
}

export interface StrategyArgs {
  name: string;
  underlying: string;
  expiry?: string | null;
  lots?: number;
  offset?: number;
  width?: number;
  delta?: number | null;
  legs?: string[];
  write?: boolean;
  curve?: boolean;
}

export async function strategy(ctx: Ctx, a: StrategyArgs): Promise<J> {
  const { cfg, now, data } = ctx;
  const exp = await pickExpiry(data, a.underlying, a.expiry, dateOf(now));
  const ch = await data.optionChain(a.underlying, exp);
  if (!ch.rows.length) throw new DataError(`No option chain for ${a.underlying} ${exp}`);
  const lot = await data.instruments.lotSize(ch.underlying);
  const built = a.name === "custom" ? (a.legs ?? []).map((s) => strat.parseLegSpec(s, ch))
    : strat.build(a.name, ch, a.lots ?? 1, a.offset ?? 0, a.width ?? 2, a.delta ?? null);
  if (!built.length) throw new UserError("custom strategy needs at least one leg, e.g. +1x26000CE");
  const analysis = strat.analyze(built, ch.spot, lot);
  const result: J = {
    name: a.name, underlying: ch.underlying, expiry: exp, spot: ch.spot, lot_size: lot, view: viewOf(a.name),
    legs: built.map((l) => ({ ...l })), analysis, greeks: strat.aggregateGreeks(built, ch.spot, now, cfg.risk_free_rate, lot),
    source: chainSource(ctx, ch), estimated: ch.estimated ?? null,
  };
  try {
    result.margin = await data.margin(built.map((l) => ({ symbol: l.symbol, side: l.side > 0 ? "BUY" : "SELL",
      quantity: l.lots * lot, price: l.premium, product: cfg.product_intraday })));
  } catch (e) {
    if (!isUserError(e)) throw e;
    result.margin = { error: message(e) };
  }
  if (analysis.naked.length && !cfg.allow_naked) {
    result.warning = "Naked short options: the risk check will BLOCK unless naked short options are allowed in Settings.";
  }
  if (a.write) await ctx.store.saveState("strategy", result);
  if (a.curve) {
    const x: number[] = [];
    for (let i = 0; i <= 160; i++) x.push(ch.spot * 0.92 + (ch.spot * 0.16 * i) / 160);
    result.curve = { x: series(x), expiry: series(x.map((s) => strat.pnlAtExpiry(built, s, lot))),
                     today: series(x.map((s) => strat.pnlNow(built, s, now, cfg.risk_free_rate, lot))) };
  }
  if (a.write) result.written = "strategy";
  return result;
}

async function watchlist(store: Store): Promise<string[]> {
  return (await store.loadState("watchlist")) ?? DEFAULT_WATCHLIST;
}

async function universe(ctx: Ctx, which: string): Promise<string[]> {
  if (which === "fno") return ctx.data.instruments.fnoStocks();
  if (which === "watchlist") return watchlist(ctx.store);
  if (which === "indices") return Object.keys(INDICES).filter((i) => INDICES[i]!.fno_segment);
  return which.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean);
}

export const SCAN_SETUPS = ["orb", ...Object.keys(scanner.DAILY), "daily"];

/** setup: orb (intraday), one daily setup, or `daily` for every daily setup at once. */
export async function scan(ctx: Ctx, setup: string, universeName = "watchlist", limit = 20, maxSymbols = 250): Promise<J> {
  const { cfg, now, data } = ctx;
  if (!SCAN_SETUPS.includes(setup)) throw new UserError(`setup must be one of ${SCAN_SETUPS.join(", ")}`);
  const symbols = (await universe(ctx, universeName)).slice(0, maxSymbols);
  const today = dateOf(now);
  const ready = at(today, "09:15") + (cfg.or_minutes + 5) * MIN;
  if (setup === "orb" && now < ready) {
    return { setup, as_of: iso(now), scanned: 0, hits: [],
             message: `too early: the ${cfg.or_minutes}-minute opening range and the first bar after it close at ${hhmm(ready)}` };
  }
  const hits: J[] = [];
  const errors: Record<string, string> = {};
  let illiquid = 0;
  let fetched = 0;
  const closed = minutesOfDay(now) >= parseHhmm("15:30");
  const rules = setup === "daily" ? Object.keys(scanner.DAILY) : [setup];
  for (const sym of symbols) {
    try {
      if (setup === "orb") {
        const df = await intraday(data, sym, today);
        fetched++;
        const hit = scanner.orb(sym, df.filter((b) => b.t < now), now, cfg);
        if (hit) hits.push(hit);
        continue;
      }
      let dly = await daily(data, sym, today);
      // Today's daily bar is still forming during the session: use completed sessions only.
      if (!closed) dly = dly.filter((b) => dateOf(b.t) < today);
      fetched++;
      const [ok] = scanner.liquid(dly, cfg.scan_min_price ?? 0, cfg.scan_min_turnover_cr ?? 0);
      if (!ok && !indexInfo(sym)) {
        illiquid++;
        continue;
      }
      for (const name of rules) {
        const hit = scanner.DAILY[name]!(sym, dly);
        if (hit) hits.push(hit);
      }
    } catch (e) {
      if (!isUserError(e)) throw e;
      errors[sym] = message(e);
    }
  }
  const ranked = scanner.rank(hits);
  const failed = Object.keys(errors).length;
  const out: J = { setup, as_of: iso(now), universe: universeName, scanned: symbols.length, fetched, failed, illiquid,
                   matched: ranked.length, hits: ranked.slice(0, limit), errors: failed };
  if (setup !== "orb") {
    out.data_through = closed ? today : "the previous session" +
      (minutesOfDay(now) >= parseHhmm("09:15") ? " (today's daily bar is still forming)" : "");
  }
  if (failed) out.partial = `fetched ${fetched} of ${symbols.length} symbols (${failed} failed): the scan is partial`;
  out.note = "A hit matched a rule. It is not a buy, and a setup on a chart is not a prediction.";
  return out;
}

export async function entryCheck(ctx: Ctx, symbol: string, setup = "orb", above: number | null = null, below: number | null = null,
                                 write = false): Promise<J> {
  const { cfg, now, data } = ctx;
  const sym = symbol.toUpperCase();
  const ph = phase(now, cfg.holidays);
  if (ph === "holiday") {
    return { symbol: sym, setup, state: "closed", as_of: iso(now), detail: "the market is closed today (weekend or holiday)" };
  }
  const today = dateOf(now);
  const df = await intraday(data, symbol, today);
  const prev = setup === "pdh" ? ind.prevDayLevels(await daily(data, symbol, today, 30), today) : null;
  const seen = df.filter((b) => b.t < now);
  const res = entryMod.check(seen, now, setup, {
    or_minutes: cfg.or_minutes, expire: setup === "orb" ? cfg.entry_expiry : cfg.entry_cutoff, above, below, prev,
    no_entries_before: cfg.no_entries_before, min_volume_x: cfg.min_volume_x,
  });
  res.symbol = sym;
  if (ph === "before-open" || ph === "pre-open") res.detail = "not open yet: the session starts at 09:15 IST";
  if (res.state === "triggered" && write) {
    const a = ind.atr(seen, 14);
    const lastAtr = a[a.length - 1];
    res.atr = lastAtr !== undefined && Number.isFinite(lastAtr) ? rnd(lastAtr) : null;
    await ctx.store.saveState("setup", res);
    res.written = "setup";
  }
  return res;
}

export interface PlanArgs {
  kind?: string | null;
  stop?: string | null;
  target?: string | null;
  option?: string;
  strike_offset?: number;
  expiry?: string | null;
  symbol?: string | null;
  side?: string;
  entry?: number | null;
  write?: boolean;
}

export async function exitPlan(ctx: Ctx, a: PlanArgs): Promise<J> {
  const { cfg, now, data, store } = ctx;
  let p: J;
  if (a.kind === "strategy") {
    const st = await store.loadState("strategy");
    if (!st) throw new DataError("No saved strategy. Build one in Strategy and press \"Use for trade\" first.");
    p = planMod.strategyPlan(st, a.stop || "maxloss-pct:50", a.target || "maxprofit-pct:60", cfg.squareoff);
    if (st.source) p.premium_source = st.source;
    const setup = await store.loadState("setup");
    if (setup && setup.symbol === p.symbol && setup.state === "triggered") {
      p.trigger_time = setup.trigger_time ?? null;
      p.setup = `${setup.setup} -> ${p.strategy}`;
    }
  } else {
    let setup = await store.loadState("setup");
    if (a.entry) {
      if (!a.symbol) throw new UserError("a manual entry price needs a symbol");
      const sym = a.symbol.toUpperCase();
      const side = a.side ?? "long";
      if (side !== "long" && side !== "short") throw new UserError("side must be long or short");
      setup = { symbol: sym, side, entry: a.entry, setup: "manual", range: setup && setup.symbol === sym ? (setup.range ?? null) : null };
    }
    if (!setup) throw new DataError("No setup yet. Check the entry trigger first, or give a symbol, side and entry price.");
    const sym: string = setup.symbol;
    if (setup.state != null && setup.state !== "triggered") {
      throw new UserError(`the setup for ${sym} has not triggered (${setup.state}). Wait for the trigger or plan ahead with a manual entry price`);
    }
    if (now >= at(dateOf(now), cfg.squareoff)) {
      throw new UserError(`it is past the square-off time ${cfg.squareoff}: no new intraday plan today`);
    }
    const kind = a.kind || (indexInfo(sym) ? "option" : "equity");
    const stop = a.stop || (setup.range ? "or-mid" : "pct:0.5");
    const target = a.target || "1.5R";
    if (kind === "equity") {
      let tick = planMod.TICK;
      try {
        tick = (await data.instrument(sym)).tick_size || planMod.TICK;
      } catch (e) {
        if (!isUserError(e)) throw e;
      }
      p = planMod.linearPlan(setup, "equity", stop, target, cfg.squareoff, sym, 1, 0, tick);
    } else if (kind === "future") {
      const fut = await data.instrument(`${sym} FUT`);
      const q = await data.quote([sym, `${sym} FUT`]);
      const spot = q[sym];
      const fq = q[`${sym} FUT`];
      p = planMod.linearPlan(setup, "future", stop, target, cfg.squareoff, fut.symbol, fut.lot_size, spot && fq ? fq.ltp - spot.ltp : 0);
    } else if (kind === "option") {
      const exp = await pickExpiry(data, sym, a.expiry, dateOf(now));
      const ch = await data.optionChain(sym, exp);
      if (!ch.rows.length) throw new DataError(`No option chain for ${sym} ${exp}`);
      const want = a.option && a.option !== "auto" ? a.option.toUpperCase() : setup.side === "long" ? "CE" : "PE";
      if (want !== "CE" && want !== "PE") throw new UserError("option must be auto, CE or PE");
      const step = strat.strikeStep(ch);
      let near = (ch.rows[0] as fno.ChainRow).strike;
      for (const k of fno.strikes(ch)) if (Math.abs(k - setup.entry) < Math.abs(near - setup.entry)) near = k;
      const leg = strat.makeLeg(ch, near + (a.strike_offset ?? 0) * step * (want === "CE" ? 1 : -1), want, 1, 1);
      p = planMod.optionPlan(setup, leg, await data.instruments.lotSize(sym), stop, target, cfg.squareoff, cfg.risk_free_rate, now);
      p.premium_source = chainSource(ctx, ch);
    } else {
      throw new UserError("kind must be equity, future, option or strategy");
    }
  }
  p.created = iso(now);
  if (a.write) {
    await store.saveState("plan", p);
    return { ...p, written: "plan" };
  }
  return p;
}

export async function getPlan(store: Store): Promise<J> {
  return { plan: await store.loadState("plan"), setup: await store.loadState("setup"), strategy: await store.loadState("strategy") };
}

export async function timemachine(ctx: Ctx, paths = 10000, seed = 42, days = 59, window = 2): Promise<J> {
  const { cfg, now, data, store } = ctx;
  const p = await planOrDie(store);
  const day = dateOf(parseIso(p.created));
  const df5 = await intraday(data, p.symbol, day, days);
  let start: number;
  if (p.trigger_time) start = parseIso(p.trigger_time) + 5 * MIN;
  else {
    start = Math.floor(now / MIN) * MIN;
    start += ((5 - (minutesOfDay(start) % 5)) % 5) * MIN;
  }
  const sim = tm.simulate(p, df5, start, paths, seed, cfg.risk_free_rate, window, days);
  const rep = tm.replay(p, df5, day, cfg, days);
  const orders = await store.loadState("orders");
  const brief: J = {};
  for (const k of ["symbol", "kind", "side", "basis", "entry", "stop", "target", "stop_pnl", "target_pnl", "risk_per_unit",
                   "reward_per_unit", "rr"]) brief[k] = p[k] ?? null;
  const out: J = {
    plan: brief, monte_carlo: sim, replay: rep, verdict: sim.verdict.line, verdict_notes: sim.verdict.notes,
    caveat: `Simulation from the prior ${sim.sessions_sampled} full sessions' 5-minute bars (seed ${seed}), ` +
      "constant IV for options. Not a prediction: results, RBI policy, budget and expiry days can do what those sessions never did.",
  };
  if (rep.fired) {
    out.replay_line = `History: the same rule on ${rep.sessions} real sessions fired ${rep.fired} times: ` +
      `${rep.target} target, ${rep.stop} stop, ${rep.flat} neither. Average R ${signed(rep.avg_r, 3)}.`;
  }
  if (orders && orders.units) out.sized = { units: orders.units, expected_pnl: rnd(sim.pnl_per_unit.mean * orders.units) };
  return out;
}

export async function size(ctx: Ctx, maxLoss: number | null = null, write = false): Promise<J> {
  const { cfg, now, data, store } = ctx;
  const p = await planOrDie(store);
  const created = String(p.created ?? "").slice(0, 10);
  if (created && created !== dateOf(now)) throw new UserError(`the plan is from ${created}, not today. Make a new one.`);
  let quoteTs: string | null = null;
  let ltp: number | null = null;
  // Re-measure risk from a fresh price: the underlying for underlying-basis plans, the option for premium stops.
  const watch: string = p.basis === "premium" ? p.contract : p.symbol;
  try {
    const q = (await data.quote([watch]))[watch];
    if (q) {
      quoteTs = iso(q.ts ?? now);
      ltp = q.ltp;
    }
  } catch (e) {
    if (!isUserError(e)) throw e;
  }
  const info = indexInfo(p.symbol);
  const orders = await sizing.size(p, cfg, {
    margin_fn: (legs) => data.margin(legs), available: await available(ctx), quote_ts: quoteTs,
    exchange: info && info.exchange === "BSE" ? "BSE" : "NSE", max_loss: maxLoss, now, ltp,
  });
  if (write) {
    await store.saveState("orders", orders);
    return { ...orders, written: "orders" };
  }
  return orders;
}

export async function risk(ctx: Ctx): Promise<J> {
  const { cfg, now, store } = ctx;
  const p = await planOrDie(store);
  const orders = await store.loadState("orders");
  if (!orders) throw new DataError("No sized order yet. Size the position first.");
  let ban: string[] | null = null;
  if (!indexInfo(p.symbol) && p.kind !== "equity") {
    try {
      ban = await ctx.nse.banList();
    } catch (e) {
      if (!isUserError(e)) throw e;
    }
  }
  const open: J[] = (await store.loadState("positions")) ?? [];
  const verdict = riskMod.check(cfg, p, orders, await store.readJournal(), now,
    { ban_list: ban, available: await available(ctx), open_positions: open.length });
  await store.saveState("risk", verdict);
  return verdict;
}

export async function ticketShow(ctx: Ctx): Promise<J> {
  const p = await planOrDie(ctx.store);
  const orders = await ctx.store.loadState("orders");
  if (!orders) throw new DataError("No sized order yet. Size the position first.");
  return ticketMod.build(p, orders, await ctx.store.loadState("risk"), ctx.now);
}

export async function ticketConfirm(ctx: Ctx, orderHash: string): Promise<J> {
  const t = await ticketShow(ctx);
  const orders = await ctx.store.loadState("orders");
  const p = await ctx.store.loadState("plan");
  if (orderHash !== orders.hash) throw new TicketError(`Hash mismatch: confirm needs ${orders.hash}`);
  if (ctx.cfg.halt) throw new TicketError("The emergency stop is on: no new paper entries until you switch it off.");
  const open: J[] = (await ctx.store.loadState("positions")) ?? [];
  if (open.some((x) => x.id === orders.hash)) throw new TicketError("This order is already open as a paper position.");
  if (ctx.cfg.max_open_positions && open.length >= ctx.cfg.max_open_positions) {
    throw new TicketError(`${open.length} paper positions are open, the limit is ${ctx.cfg.max_open_positions}. Close one first.`);
  }
  await ctx.store.appendJournal({ type: "confirm", ts: iso(ctx.now), hash: orders.hash, mode: "paper", symbol: p.symbol,
    kind: p.kind, legs: orders.legs, loss_at_stop: orders.loss_at_stop });
  await ctx.store.saveState("positions", [...open, paper.open(p, orders, ctx.now)]);
  return { confirmed: orders.hash, mode: "paper",
           next: "Paper trade opened at the planned prices. Nothing was sent to a broker. Follow it under Paper positions.",
           ticket: t };
}

export async function journal(ctx: Ctx, tail = 50): Promise<J[]> {
  const rows = await ctx.store.readJournal();
  return tail > 0 ? rows.slice(-tail) : [];
}

export async function journalClose(ctx: Ctx, pnl: number, symbol: string | null, note: string | null): Promise<J[]> {
  await ctx.store.appendJournal({ type: "close", ts: iso(ctx.now), pnl, symbol, note });
  if (symbol) { // a result typed in by hand replaces the simulated position on that symbol
    const open: J[] = (await ctx.store.loadState("positions")) ?? [];
    const left = open.filter((x) => x.symbol !== symbol);
    if (left.length !== open.length) await ctx.store.saveState("positions", left);
  }
  return journal(ctx);
}

// --- paper positions -------------------------------------------------------------------

async function pricesFor(ctx: Ctx, positions: J[]): Promise<Record<string, number>> {
  const prices: Record<string, number> = {};
  const syms = paper.symbolsNeeded(positions);
  if (!syms.length) return prices;
  try {
    for (const [s, q] of Object.entries(await ctx.data.quote(syms))) prices[s] = q.ltp;
  } catch (e) {
    if (!isUserError(e)) throw e;
  }
  // A future with no price of its own on this data source is followed through its underlying's move.
  for (const pos of positions) {
    const leg = (pos.legs as J[])[0] as J;
    const u = prices[pos.symbol];
    if (pos.kind === "future" && prices[leg.symbol] === undefined && u !== undefined && pos.underlying_entry != null) {
      prices[leg.symbol] = rnd(leg.price + (u - pos.underlying_entry));
    }
  }
  return prices;
}

/** Marks every open paper position, closes the ones at their stop, target or square-off, and totals the account. */
export async function positions(ctx: Ctx): Promise<J> {
  const { cfg, now, store } = ctx;
  const open: J[] = (await store.loadState("positions")) ?? [];
  const prices = await pricesFor(ctx, open);
  const kept: J[] = [];
  const closed: J[] = [];
  for (const pos of open) {
    const ex = paper.exitNow(pos, prices, now);
    if (ex) {
      const entry = paper.close(pos, ex.fills, ex.reason, now, cfg);
      await store.appendJournal(entry);
      closed.push(entry);
    } else kept.push(pos);
  }
  if (closed.length) await store.saveState("positions", kept);
  const journalRows = await store.readJournal();
  const today = dateOf(now);
  const closes = journalRows.filter((e) => e.type === "close");
  const realised = closes.reduce((t, e) => t + Number(e.pnl ?? 0), 0);
  const view = kept.map((pos) => ({ ...pos, unrealised: paper.unrealised(pos, prices),
    marks: Object.fromEntries((pos.legs as J[]).map((l) => [l.symbol, prices[l.symbol] ?? null])),
    underlying_price: prices[pos.symbol] ?? null }));
  const known = view.every((v) => v.unrealised !== null);
  const unrealised = known ? view.reduce((t, v) => t + (v.unrealised as number), 0) : null;
  return {
    as_of: iso(now), source: sourceOf(ctx), halt: !!cfg.halt, positions: view, closed_now: closed,
    account: {
      capital: Number(cfg.capital), realised: rnd(realised), unrealised: unrealised === null ? null : rnd(unrealised),
      equity: unrealised === null ? null : rnd(Number(cfg.capital) + realised + unrealised),
      realised_today: rnd(closes.filter((e) => String(e.ts).slice(0, 10) === today).reduce((t, e) => t + Number(e.pnl ?? 0), 0)),
      trades_today: journalRows.filter((e) => e.type === "confirm" && String(e.ts).slice(0, 10) === today).length,
      closed_trades: closes.length, wins: closes.filter((e) => Number(e.pnl ?? 0) > 0).length,
    },
    limits: { max_loss_per_trade: cfg.max_loss_per_trade, daily_loss_cap: cfg.daily_loss_cap, max_trades_per_day: cfg.max_trades_per_day,
              max_open_positions: cfg.max_open_positions },
    note: "Paper positions are simulated. Stops, targets and the square-off are applied when this screen checks prices, " +
      "at the planned level for shares and futures and at the latest price for options.",
  };
}

export async function positionClose(ctx: Ctx, id: string): Promise<J> {
  const open: J[] = (await ctx.store.loadState("positions")) ?? [];
  const pos = open.find((x) => x.id === id);
  if (!pos) throw new UserError("that paper position is not open any more");
  const prices = await pricesFor(ctx, [pos]);
  const fills: Record<string, number> = {};
  for (const l of pos.legs as J[]) {
    const px = prices[l.symbol];
    if (px === undefined) {
      throw new DataError(`There is no current price for ${l.symbol} from this data source, so it cannot be closed at the market. ` +
        "Record the result by hand in the Journal instead.");
    }
    fills[l.symbol] = px;
  }
  await ctx.store.appendJournal(paper.close(pos, fills, "closed by hand", ctx.now, ctx.cfg));
  await ctx.store.saveState("positions", open.filter((x) => x.id !== id));
  return positions(ctx);
}

/** The emergency stop. While it is on, the risk check blocks and no ticket can be confirmed. */
export async function setHalt(ctx: Ctx, on: boolean): Promise<J> {
  const current = (await ctx.store.loadState("config")) ?? {};
  await ctx.store.saveState("config", { ...current, halt: on });
  ctx.cfg.halt = on;
  await ctx.store.appendJournal({ type: "note", ts: iso(ctx.now), note: on ? "Emergency stop switched ON" : "Emergency stop switched off" });
  return { halt: on };
}

// --- backtest --------------------------------------------------------------------------

const HISTORY_REACH: Record<string, Record<number, string>> = {
  yahoo: { 1: "about 7 days", 5: "about 60 days", 15: "about 60 days" },
  dhan: { 1: "about 5 years", 5: "about 5 years", 15: "about 5 years" },
  demo: { 5: "the recorded sessions only" },
};

export async function backtestOptions(ctx: Ctx): Promise<J> {
  const { cfg } = ctx;
  const src = sourceOf(ctx);
  return {
    source: src, setups: bt.SETUPS, bar_sizes: Object.keys(HISTORY_REACH[src.id] ?? {}).map(Number), history: HISTORY_REACH[src.id],
    today: dateOf(ctx.now), instruments: [...MAIN_INDICES.filter((s) => s !== "INDIAVIX"), ...(await watchlist(ctx.store))],
    defaults: { capital: cfg.capital, max_loss_per_trade: cfg.max_loss_per_trade, daily_loss_cap: cfg.daily_loss_cap,
                leverage_cap: cfg.leverage_cap, or_minutes: cfg.or_minutes, entry_expiry: cfg.entry_expiry, squareoff: cfg.squareoff,
                no_entries_before: cfg.no_entries_before },
  };
}

export interface BacktestInput {
  symbol: string;
  kind?: string;
  setup: string;
  sides?: string;
  stop_rule: string;
  target_rule: string;
  bar_minutes?: number;
  from: string;
  to: string;
  capital?: number | null;
  max_loss_per_trade?: number | null;
  daily_loss_cap?: number | null;
  or_minutes?: number | null;
  entry_expiry?: string | null;
  squareoff?: string | null;
  lot_size?: number | null;
  costs?: boolean;
  slippage_pct?: number | null;
  name?: string | null;
  save?: boolean;
}

export async function backtestRun(ctx: Ctx, input: BacktestInput): Promise<J> {
  const { cfg, now, data, store } = ctx;
  const symbol = input.symbol.toUpperCase();
  const info = indexInfo(symbol);
  const kind = (input.kind ?? (info ? "future" : "equity")) as "equity" | "future";
  if (info && kind === "equity") throw new UserError(`${symbol} is an index: it can only be tested as a future`);
  // A session still running is left out: its trade could not be judged to the square-off yet.
  const today = now >= at(dateOf(now), "15:30") ? dateOf(now) : addDays(dateOf(now), -1);
  const args: bt.BacktestArgs = {
    symbol, kind, setup: input.setup, sides: (input.sides ?? "both") as bt.BacktestArgs["sides"], stop_rule: input.stop_rule,
    target_rule: input.target_rule, bar_minutes: input.bar_minutes ?? 5, from: input.from, to: input.to > today ? today : input.to,
    capital: input.capital ?? cfg.capital, max_loss_per_trade: input.max_loss_per_trade ?? cfg.max_loss_per_trade,
    daily_loss_cap: input.daily_loss_cap ?? cfg.daily_loss_cap, leverage_cap: cfg.leverage_cap,
    or_minutes: input.or_minutes ?? cfg.or_minutes, entry_expiry: input.entry_expiry ?? cfg.entry_expiry,
    no_entries_before: cfg.no_entries_before ?? null, squareoff: input.squareoff ?? cfg.squareoff, lot_size: 1,
    costs: input.costs ?? true, slippage_pct: input.slippage_pct ?? 0, exchange: info && info.exchange === "BSE" ? "BSE" : "NSE", tick: planMod.TICK,
  };
  if (kind === "future") {
    if (input.lot_size) args.lot_size = input.lot_size;
    else {
      let lot = 1;
      try {
        lot = await data.instruments.lotSize(symbol);
      } catch {
        lot = 1; // the instrument list is unavailable: ask for the lot size instead of guessing
      }
      if (lot <= 1) throw new UserError(`The lot size for ${symbol} could not be looked up. Type it in the Lot size box and run again.`);
      args.lot_size = lot;
    }
  }
  bt.validate(args);
  const span = args.bar_minutes * MIN;
  const bars = (await data.candles(symbol, args.bar_minutes, addDays(args.from, -7), args.to)).filter((b) => b.t + span <= now);
  if (!bars.length) throw new DataError(`No ${args.bar_minutes}-minute history for ${symbol} from ${sourceOf(ctx).label}.`);
  const result = bt.run(args, bars, cfg);
  result.source = sourceOf(ctx);
  result.name = input.name || `${symbol} · ${bt.SETUPS[args.setup]!.label} · ${result.period.first_session} to ${result.period.last_session}`;
  if (input.save ?? true) {
    result.id = await store.saveRun({ name: result.name, config: args,
      summary: { ...result.summary, period: result.period, source: result.source.label }, result });
  }
  return result;
}

export async function backtestPresets(store: Store): Promise<J[]> {
  return (await store.loadState("backtest_presets")) ?? [];
}

export async function backtestPresetSave(store: Store, name: string, config: J): Promise<J[]> {
  const label = name.trim();
  if (!label) throw new UserError("give the saved setup a name");
  const items = (await backtestPresets(store)).filter((p) => p.name !== label);
  if (items.length >= 30) throw new UserError("30 saved setups is the limit: delete one first");
  items.push({ name: label, config });
  await store.saveState("backtest_presets", items);
  return items;
}

export async function backtestPresetDelete(store: Store, name: string): Promise<J[]> {
  const items = (await backtestPresets(store)).filter((p) => p.name !== name);
  await store.saveState("backtest_presets", items);
  return items;
}

// --- alerts ----------------------------------------------------------------------------

export async function alertsList(store: Store): Promise<J[]> {
  return (await store.loadState("alerts")) ?? [];
}

export async function alertsAdd(ctx: Ctx, fromPlan = false, symbol: string | null = null, above: number | null = null,
                                below: number | null = null, label: string | null = null): Promise<J[]> {
  const items = await alertsList(ctx.store);
  if (fromPlan) items.push(...alertsMod.fromPlan(await planOrDie(ctx.store)));
  else {
    if (!symbol || (above === null && below === null)) throw new DataError("an alert needs a symbol and a price above or below");
    const sym = symbol.toUpperCase();
    if (above !== null) items.push(alertsMod.newAlert("price", sym, ">=", above, label || `${sym} >= ${above}`));
    if (below !== null) items.push(alertsMod.newAlert("price", sym, "<=", below, label || `${sym} <= ${below}`));
  }
  if (items.length > 200) throw new UserError("too many alerts: clear some first");
  await ctx.store.saveState("alerts", items);
  return items;
}

export async function alertsClear(store: Store): Promise<J[]> {
  await store.saveState("alerts", []);
  return [];
}

export async function alertsCheck(ctx: Ctx): Promise<J> {
  const items = await alertsList(ctx.store);
  const syms = alertsMod.symbolsNeeded(items);
  const prices: Record<string, number> = {};
  if (syms.length) for (const [s, q] of Object.entries(await ctx.data.quote(syms))) prices[s] = q.ltp;
  const fired = alertsMod.evaluate(items, prices, ctx.now);
  if (fired.length) await ctx.store.saveState("alerts", items);
  return { as_of: iso(ctx.now), prices, fired, pending: items.filter((a) => !a.fired) };
}

// --- research --------------------------------------------------------------------------

const MONTHS = ["jan", "feb", "mar", "apr", "may", "jun", "jul", "aug", "sep", "oct", "nov", "dec"];

/** NSE writes times as 29-Oct-2026 08:12:40 (IST). */
function parseNseTime(text: unknown): number | null {
  const m = /^(\d{2})-([A-Za-z]{3})-(\d{4}) (\d{2}):(\d{2}):(\d{2})$/.exec(String(text ?? ""));
  if (!m) return null;
  const month = MONTHS.indexOf((m[2] as string).toLowerCase());
  if (month < 0) return null;
  const ms = Date.parse(`${m[3]}-${String(month + 1).padStart(2, "0")}-${m[1]}T${m[4]}:${m[5]}:${m[6]}+05:30`);
  return Number.isNaN(ms) ? null : ms;
}

export async function news(ctx: Ctx, symbols: string | null = null, hours = 12): Promise<J> {
  const syms = symbols ? symbols.split(",").map((s) => s.trim().toUpperCase()).filter(Boolean) : [...(await watchlist(ctx.store))];
  const p = await ctx.store.loadState("plan");
  if (p && !symbols && !indexInfo(p.symbol) && !syms.includes(p.symbol)) syms.push(p.symbol);
  const cutoff = ctx.now - hours * 3600_000;
  const out: J[] = [];
  const errors: Record<string, string> = {};
  for (const sym of syms.slice(0, 25)) {
    try {
      for (const item of await ctx.nse.announcements(sym, Math.max(1, Math.ceil(hours / 24)))) {
        const ts = parseNseTime(item.time);
        if (ts === null || ts >= cutoff) out.push({ ...item, time: ts !== null ? iso(ts) : item.time });
      }
    } catch (e) {
      if (!isUserError(e)) throw e;
      errors[sym] = message(e);
    }
  }
  out.sort((a, b) => String(b.time).localeCompare(String(a.time)));
  return { symbols: syms, hours, announcements: out, errors };
}

export async function results(ctx: Ctx, symbol: string, quarters = 8): Promise<J> {
  const rows = (await ctx.nse.results(symbol)).filter((r) => r.revenue !== null || r.net_profit !== null).slice(0, quarters);
  rows.forEach((cur, i) => {
    const older = rows[i + 1];
    if (older) for (const k of ["revenue", "net_profit"]) if (cur[k] && older[k]) cur[`${k}_qoq_pct`] = rnd((cur[k] / older[k] - 1) * 100, 1);
    const yoy = rows[i + 4];
    if (yoy) for (const k of ["revenue", "net_profit", "eps"]) if (cur[k] && yoy[k]) cur[`${k}_yoy_pct`] = rnd((cur[k] / yoy[k] - 1) * 100, 1);
  });
  return { symbol: symbol.toUpperCase(), quarters: rows,
           note: "From NSE results filings (units as filed, usually Rs lakh). Verify against the filing before acting." };
}

export async function insider(ctx: Ctx, kind: string, symbol: string | null = null, days = 30): Promise<J> {
  if (kind === "deals") {
    const deals = await ctx.nse.largeDeals();
    if (!symbol) return deals;
    const sym = symbol.toUpperCase();
    return Object.fromEntries(Object.entries(deals).map(([k, v]) => [k, v.filter((d) => d.symbol === sym)]));
  }
  if (kind === "pit") return ctx.nse.insider(symbol, days);
  throw new UserError("kind must be deals or pit");
}

export async function ban(ctx: Ctx): Promise<J> {
  return { ban_list: await ctx.nse.banList() };
}

export function charges(cfg: J, segment: string, buy: number, sell: number, exchange = "NSE", orders = 2): J {
  return { segment, venue: exchange, rates_effective: chg.RATES.effective,
           ...chg.compute(segment, buy, sell, exchange, orders, cfg.brokerage, cfg.charges_override) };
}
