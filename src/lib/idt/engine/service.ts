/* eslint-disable @typescript-eslint/no-explicit-any */
// The app's operations, shared by every API endpoint. Each returns plain JSON-able data and throws
// DataError / UserError / TicketError with messages meant for the user.
import type { MarketData } from "../data/base";
import * as dhanAuth from "../data/dhanAuth";
import type { NSE } from "../data/nse";
import * as alertsMod from "./alerts";
import * as chg from "./charges";
import { DEFAULTS, DEFAULT_WATCHLIST, mergeConfig } from "./config";
import * as entryMod from "./entry";
import * as fno from "./fno";
import * as ind from "./indicators";
import type { Bar } from "./indicators";
import { INDICES, indexInfo, phase } from "./market";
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
}

export interface Ctx {
  cfg: J;
  now: number;
  data: MarketData;
  nse: NSE;
  store: Store;
  demo: boolean;
  dhanEnv: dhanAuth.DhanEnv;
  dhanSessions: dhanAuth.SessionStore;
}

export const MAIN_INDICES = ["NIFTY", "BANKNIFTY", "FINNIFTY", "MIDCPNIFTY", "SENSEX", "INDIAVIX"];

// Settings the app may change.
export const EDITABLE_CONFIG = ["mode", "capital", "max_loss_per_trade", "daily_loss_cap", "max_trades_per_day", "leverage_cap",
  "or_minutes", "entry_expiry", "entry_cutoff", "squareoff", "allow_short", "allow_naked", "block_expiry_day_selling",
  "min_premium", "stale_quote_seconds", "require_ban_check"].sort();
const NUMERIC = ["capital", "max_loss_per_trade", "daily_loss_cap", "max_trades_per_day", "leverage_cap", "or_minutes",
  "min_premium", "stale_quote_seconds"];
const TIMES = ["entry_expiry", "entry_cutoff", "squareoff"];
const FLAGS = ["allow_short", "allow_naked", "block_expiry_day_selling", "require_ban_check"];

export async function loadConfig(store: Store, demo: boolean): Promise<J> {
  const cfg = mergeConfig(DEFAULTS, (await store.loadState("config")) ?? {});
  cfg.data_provider = demo ? "fixture" : "dhan";
  return cfg;
}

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
  if (ctx.cfg.mode !== "live") return Number(ctx.cfg.capital);
  try {
    const v = Number((await ctx.data.funds()).available);
    return Number.isFinite(v) ? v : null;
  } catch (e) {
    if (isUserError(e)) return null;
    throw e;
  }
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
  for (const k of ["capital", "max_loss_per_trade", "daily_loss_cap", "max_trades_per_day", "allow_short", "allow_naked"]) limits[k] = cfg[k];
  return {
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
    if (k === "mode" && v !== "paper" && v !== "live") throw new UserError("mode must be paper or live");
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
  const board: J = {};
  for (const sym of MAIN_INDICES) {
    try {
      const v = await indexView(ctx, sym, 5, 1);
      board[sym] = { last: v.last, change_pct: v.change_pct, orb: v.orb, ema: v.ema, cpr_read: v.cpr_read, day: v.day };
    } catch (e) {
      if (!isUserError(e)) throw e;
      board[sym] = { error: message(e) };
    }
  }
  return { as_of: iso(ctx.now), indices: board };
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
  const verdict = riskMod.check(cfg, p, orders, await store.readJournal(), now, { ban_list: ban, available: await available(ctx) });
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
  await ctx.store.appendJournal({ type: "confirm", ts: iso(ctx.now), hash: orders.hash, mode: ctx.cfg.mode, symbol: p.symbol,
    kind: p.kind, legs: orders.legs, loss_at_stop: orders.loss_at_stop });
  return { confirmed: orders.hash, mode: ctx.cfg.mode,
           next: ctx.cfg.mode === "paper" ? "Paper mode: recorded as a paper fill at the planned prices."
             : "Place the ticket in your broker now. Nothing has been sent.",
           ticket: t };
}

export async function journal(ctx: Ctx, tail = 50): Promise<J[]> {
  const rows = await ctx.store.readJournal();
  return tail > 0 ? rows.slice(-tail) : [];
}

export async function journalClose(ctx: Ctx, pnl: number, symbol: string | null, note: string | null): Promise<J[]> {
  await ctx.store.appendJournal({ type: "close", ts: iso(ctx.now), pnl, symbol, note });
  return journal(ctx);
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
