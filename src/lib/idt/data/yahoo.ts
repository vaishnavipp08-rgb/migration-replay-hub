/* eslint-disable @typescript-eslint/no-explicit-any */
// Free delayed prices for Indian indices and NSE shares, read from Yahoo Finance's public chart feed.
// It needs no account. It carries prices and history only: no margins or funds, and intraday history
// reaches back about 60 days (7 days for 1-minute bars). Prices can lag the exchange.
//
// Option chains (not in the original Python project, which only read them from Dhan): the market chain is
// read from the NSE website when it answers. When it does not (BSE underlyings, or NSE refusing the request)
// the chain is ESTIMATED: the exchange's real strikes, expiries and lot sizes, with premiums from the
// Black-Scholes model. An estimated chain is always marked `estimated` and carries no open interest.
import * as fno from "../engine/fno";
import type { ChainRow, OptionChain, OptionQuote } from "../engine/fno";
import type { Bar } from "../engine/indicators";
import { indexInfo, yearsToExpiry } from "../engine/market";
import { DataError, MIN, addDays, at, dateOf, minutesOfDay, rnd, type J } from "../engine/util";
import type { Instrument, MarketData, Quote } from "./base";
import type { Instruments } from "./instruments";
import type { NSE } from "./nse";

const BASE = "https://query1.finance.yahoo.com/v8/finance/chart/";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
const INDEX_TICKERS: Record<string, string> = {
  NIFTY: "^NSEI", BANKNIFTY: "^NSEBANK", FINNIFTY: "NIFTY_FIN_SERVICE.NS", MIDCPNIFTY: "NIFTY_MID_SELECT.NS",
  SENSEX: "^BSESN", BANKEX: "BSE-BANK.BO", INDIAVIX: "^INDIAVIX",
};
const INTRADAY_DAYS: Record<number, number> = { 1: 7, 5: 59, 15: 59, 30: 59, 60: 700 };
const TTL = 20_000;
const NEEDS_BROKER = "a connected Dhan account: the free delayed feed carries index and share prices only";
const CHAIN_TTL = 30_000;
const OPTION_SYMBOL = /^(\S+) (\d{4}-\d{2}-\d{2}) (\d+(?:\.\d+)?) (CE|PE)$/;
const OPTION_TICK = 0.05;

/** Annualised volatility from daily closes: the sample deviation of the last `n` daily log returns. */
export function realisedVol(closes: number[], n = 20): number | null {
  const tail = closes.filter((c) => c > 0).slice(-(n + 1));
  if (tail.length < 11) return null;
  const rets: number[] = [];
  for (let i = 1; i < tail.length; i++) rets.push(Math.log((tail[i] as number) / (tail[i - 1] as number)));
  const mean = rets.reduce((a, b) => a + b, 0) / rets.length;
  const variance = rets.reduce((a, b) => a + (b - mean) ** 2, 0) / (rets.length - 1);
  const vol = Math.sqrt(variance * 252);
  return vol > 0 ? vol : null;
}

/** Fills the Greeks of a market quote from its own IV (or the IV implied by its price when none is published). */
function withGreeks(q: OptionQuote | null, spot: number, strike: number, t: number, r: number, kind: "CE" | "PE"): OptionQuote | null {
  if (!q || q.ltp <= 0 || spot <= 0) return q;
  const sigma = q.iv > 0 ? q.iv / 100 : fno.impliedVol(q.ltp, spot, strike, t, r, kind);
  if (!sigma) return q;
  const g = fno.greeks(spot, strike, t, r, sigma, kind);
  return { ...q, iv: q.iv > 0 ? q.iv : rnd(sigma * 100), delta: g.delta, gamma: g.gamma, theta: g.theta, vega: g.vega };
}

// Answers are kept for a few seconds so one screen does not ask for the same series several times.
const cache = new Map<string, { at: number; value: Promise<J> }>();

export function ticker(symbol: string): string {
  const text = symbol.toUpperCase().trim();
  if (/\s/.test(text)) throw new DataError(`Prices for ${symbol} need ${NEEDS_BROKER}.`);
  const info = indexInfo(text);
  if (info) return INDEX_TICKERS[info.name] as string;
  if (text.startsWith("BSE:")) return `${text.slice(4)}.BO`;
  return `${text.replace(/^NSE:/, "")}.NS`;
}

/** Turns one chart answer into bars. Bars still forming at an odd timestamp (the live tick) are dropped. */
export function parseChart(payload: J, barMinutes: number | null): Bar[] {
  const r = payload?.chart?.result?.[0];
  const ts: number[] = r?.timestamp ?? [];
  const q = r?.indicators?.quote?.[0] ?? {};
  const out: Bar[] = [];
  ts.forEach((t, i) => {
    const [o, h, l, c] = [q.open?.[i], q.high?.[i], q.low?.[i], q.close?.[i]];
    if (o == null || h == null || l == null || c == null) return;
    const ms = t * 1000;
    if (barMinutes !== null) {
      const m = minutesOfDay(ms);
      if (m < 555 || m >= 930 || (m - 555) % barMinutes || ms % MIN) return; // 09:15 to 15:30 IST, aligned bars only
    }
    out.push({ t: ms, open: rnd(Number(o)), high: rnd(Number(h)), low: rnd(Number(l)), close: rnd(Number(c)), volume: Number(q.volume?.[i] ?? 0), oi: 0 });
  });
  return out.sort((a, b) => a.t - b.t);
}

/**
 * The feed sometimes leaves out a bar or two inside a session. Up to `max` missing bars between two real
 * ones are filled with the previous close and no volume (the price is taken as unchanged), so a session
 * is not thrown away for one hole. Longer gaps are left as they are.
 */
export function fillShortGaps(bars: Bar[], barMinutes: number, max = 3): Bar[] {
  const span = barMinutes * MIN;
  const out: Bar[] = [];
  for (const b of bars) {
    const prev = out[out.length - 1];
    if (prev && dateOf(prev.t) === dateOf(b.t)) {
      const missing = Math.round((b.t - prev.t) / span) - 1;
      if (missing >= 1 && missing <= max) {
        for (let k = 1; k <= missing; k++) {
          out.push({ t: prev.t + k * span, open: prev.close, high: prev.close, low: prev.close, close: prev.close, volume: 0, oi: 0 });
        }
      }
    }
    out.push(b);
  }
  return out;
}

export class YahooData implements MarketData {
  parallel = true;

  // Chains are kept for a few seconds so one screen does not ask the same chain several times.
  // Per instance: a second data source (or a test) must never see this one's cached chain.
  private chainCache = new Map<string, { at: number; value: Promise<OptionChain> }>();

  constructor(public instruments: Instruments, private fetchFn: typeof fetch = (input, init) => fetch(input, init), private now: () => number = Date.now,
              private chains: { nse?: NSE | null; riskFree?: number } = {}) {}

  private chart(symbol: string, query: string): Promise<J> {
    const url = `${BASE}${encodeURIComponent(ticker(symbol))}?${query}`;
    const hit = cache.get(url);
    if (hit && this.now() - hit.at < TTL) return hit.value;
    const value = (async () => {
      let resp: Response;
      try {
        resp = await this.fetchFn(url, { headers: { "User-Agent": UA, Accept: "application/json" }, signal: AbortSignal.timeout(20_000) });
      } catch (exc) {
        throw new DataError(`Could not reach the delayed price feed: ${exc instanceof Error ? exc.message : String(exc)}`);
      }
      let body: J = null;
      try {
        body = await resp.json();
      } catch {
        body = null;
      }
      const err = body?.chart?.error;
      if (resp.status === 404 || err?.code === "Not Found") throw new DataError(`The delayed price feed does not know ${symbol}.`);
      if (!resp.ok || err || !body?.chart?.result?.[0]) {
        throw new DataError(`The delayed price feed did not answer for ${symbol} (${err?.description ?? `HTTP ${resp.status}`}).`);
      }
      return body;
    })();
    cache.set(url, { at: this.now(), value });
    value.catch(() => cache.delete(url));
    if (cache.size > 200) for (const [k, v] of cache) if (this.now() - v.at >= TTL) cache.delete(k);
    return value;
  }

  async candles(symbol: string, interval: number | string, start: string, end: string): Promise<Bar[]> {
    const daily = String(interval).toUpperCase() === "D";
    const today = dateOf(this.now());
    let from = start;
    const minutes = daily ? null : Math.trunc(Number(interval));
    if (minutes !== null) {
      const reach = INTRADAY_DAYS[minutes];
      if (!reach) throw new DataError(`The delayed price feed has no ${interval}-minute bars.`);
      const oldest = addDays(today, -reach);
      if (from < oldest) from = oldest;
      if (end < from) return [];
    }
    const p1 = Math.floor(at(from, "00:00") / 1000);
    const p2 = Math.floor(Math.min(at(end, "23:59"), this.now() + MIN) / 1000);
    const body = await this.chart(symbol, `interval=${daily ? "1d" : `${minutes}m`}&period1=${p1}&period2=${p2}`);
    const bars = minutes === null ? parseChart(body, null) : fillShortGaps(parseChart(body, minutes), minutes);
    return bars.filter((b) => dateOf(b.t) >= start && dateOf(b.t) <= end);
  }

  async quote(symbols: string[]): Promise<Record<string, Quote>> {
    const out: Record<string, Quote> = {};
    await Promise.all(symbols.map(async (s) => {
      const opt = OPTION_SYMBOL.exec(s.toUpperCase().trim());
      if (opt) {
        try {
          const ch = await this.optionChain(opt[1] as string, opt[2] as string);
          const row = fno.chainRow(ch, Number(opt[3]));
          const leg = row ? (opt[4] === "CE" ? row.ce : row.pe) : null;
          if (leg && leg.ltp > 0) out[s] = { symbol: s, ltp: leg.ltp, open: 0, high: 0, low: 0, close: leg.prev_close, ts: ch.ts };
        } catch (e) {
          if (!(e instanceof DataError)) throw e;
        }
        return;
      }
      let meta: J;
      try {
        meta = (await this.chart(s, "interval=1d&range=5d")).chart.result[0].meta;
      } catch (e) {
        if (e instanceof DataError) return;
        throw e;
      }
      if (meta?.regularMarketPrice == null) return;
      out[s] = { symbol: s, ltp: Number(meta.regularMarketPrice), open: 0, high: Number(meta.regularMarketDayHigh ?? 0),
                 low: Number(meta.regularMarketDayLow ?? 0), close: Number(meta.previousClose ?? meta.chartPreviousClose ?? 0),
                 ts: meta.regularMarketTime ? Number(meta.regularMarketTime) * 1000 : null };
    }));
    return out;
  }

  async instrument(symbol: string): Promise<Instrument> {
    const text = symbol.toUpperCase().trim();
    const info = indexInfo(text);
    if (info || /\s/.test(text)) return this.instruments.resolve(symbol);
    return { symbol: text, security_id: "", exchange_segment: text.startsWith("BSE:") ? "BSE_EQ" : "NSE_EQ", instrument: "EQUITY",
             lot_size: 1, tick_size: 0.05, trading_symbol: text, underlying: text, expiry: null, strike: null, option_type: null };
  }

  async expiries(underlying: string): Promise<string[]> {
    const today = dateOf(this.now());
    const rows = await this.instruments.optionRows(underlying);
    const out = [...new Set(rows.map((r) => r[5]).filter((e): e is string => !!e && e >= today))].sort();
    if (!out.length) throw new DataError(`No option contracts for ${underlying.toUpperCase()} in the exchange contract list.`);
    return out;
  }

  /** The market chain from the NSE website when it answers, otherwise an estimated one (see the file header). */
  optionChain(underlying: string, expiry: string): Promise<OptionChain> {
    const info = indexInfo(underlying);
    const name = info ? info.name : underlying.toUpperCase().trim();
    const key = `${name}|${expiry}|${this.chains.nse ? "m" : "e"}`;
    const hit = this.chainCache.get(key);
    if (hit && this.now() - hit.at < CHAIN_TTL) return hit.value;
    const value = (async () => {
      const r = this.chains.riskFree ?? 0.065;
      const t = yearsToExpiry(expiry, this.now());
      let reason = "the market option chain is not switched on";
      if (this.chains.nse && info && info.exchange !== "NSE") {
        reason = `there is no free market option chain for ${info.exchange} contracts`;
      } else if (this.chains.nse) {
        try {
          const ch = await this.chains.nse.optionChain(name, expiry, !!info);
          if (ch.rows.length && ch.spot > 0) {
            return { ...ch, rows: ch.rows.map((row) => ({ strike: row.strike, ce: withGreeks(row.ce, ch.spot, row.strike, t, r, "CE"),
                                                          pe: withGreeks(row.pe, ch.spot, row.strike, t, r, "PE") })) };
          }
          reason = "the NSE website returned no rows for this expiry";
        } catch (e) {
          if (!(e instanceof DataError)) throw e;
          reason = "the NSE website did not answer";
        }
      }
      return this.modelChain(name, expiry, t, r, reason);
    })();
    this.chainCache.set(key, { at: this.now(), value });
    value.catch(() => this.chainCache.delete(key));
    if (this.chainCache.size > 60) for (const [k, v] of this.chainCache) if (this.now() - v.at >= CHAIN_TTL) this.chainCache.delete(k);
    return value;
  }

  /** NIFTY uses India VIX (the market's own 30-day figure); everything else its 20-day realised volatility. */
  private async volatility(name: string): Promise<{ vol: number; source: string }> {
    if (name === "NIFTY") {
      const vix = (await this.quote(["INDIAVIX"]))["INDIAVIX"];
      if (vix && vix.ltp > 0) return { vol: vix.ltp / 100, source: "India VIX" };
    }
    const today = dateOf(this.now());
    const vol = realisedVol((await this.candles(name, "D", addDays(today, -60), today)).map((b) => b.close));
    if (!vol) throw new DataError(`Not enough daily prices for ${name} to estimate option premiums.`);
    return { vol, source: `${name}'s 20-day realised volatility` };
  }

  private async modelChain(name: string, expiry: string, t: number, r: number, reason: string): Promise<OptionChain> {
    const contracts = (await this.instruments.optionRows(name)).filter((row) => row[5] === expiry);
    if (!contracts.length) throw new DataError(`No ${name} option contracts expire on ${expiry} in the exchange contract list.`);
    const q = (await this.quote([name]))[name];
    if (!q || !(q.ltp > 0)) throw new DataError(`The delayed price feed has no price for ${name}, so its options cannot be estimated.`);
    const { vol, source } = await this.volatility(name);
    const byStrike = new Map<number, ChainRow>();
    for (const row of contracts) {
      const strike = row[6];
      const kind = row[7] as "CE" | "PE";
      const price = Math.max(OPTION_TICK, rnd(Math.round(fno.bsPrice(q.ltp, strike, t, r, vol, kind) / OPTION_TICK) * OPTION_TICK));
      const g = fno.greeks(q.ltp, strike, t, r, vol, kind);
      const quote: OptionQuote = { ltp: price, iv: rnd(vol * 100), oi: 0, prev_oi: 0, volume: 0, prev_close: 0, delta: g.delta, gamma: g.gamma,
                                   theta: g.theta, vega: g.vega, bid: price, ask: price, security_id: row[2] };
      const entry = byStrike.get(strike) ?? { strike, ce: null, pe: null };
      if (kind === "CE") entry.ce = quote;
      else entry.pe = quote;
      byStrike.set(strike, entry);
    }
    return { underlying: name, expiry, spot: q.ltp, rows: [...byStrike.values()].sort((a, b) => a.strike - b.strike), ts: q.ts,
             estimated: { vol_pct: rnd(vol * 100), vol_source: source, reason } };
  }

  funds(): Promise<J> {
    return Promise.reject(new DataError(`Broker funds need ${NEEDS_BROKER}.`));
  }
  margin(): Promise<J> {
    return Promise.reject(new DataError(`Broker margin needs ${NEEDS_BROKER}.`));
  }
}
