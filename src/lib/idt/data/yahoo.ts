/* eslint-disable @typescript-eslint/no-explicit-any */
// Free delayed prices for Indian indices and NSE shares, read from Yahoo Finance's public chart feed.
// It needs no account. It carries prices and history only: no option chains, margins or funds, and
// intraday history reaches back about 60 days (7 days for 1-minute bars). Prices can lag the exchange.
import type { OptionChain } from "../engine/fno";
import type { Bar } from "../engine/indicators";
import { indexInfo } from "../engine/market";
import { DataError, MIN, addDays, at, dateOf, minutesOfDay, rnd, type J } from "../engine/util";
import type { Instrument, MarketData, Quote } from "./base";
import type { Instruments } from "./instruments";

const BASE = "https://query1.finance.yahoo.com/v8/finance/chart/";
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36";
const INDEX_TICKERS: Record<string, string> = {
  NIFTY: "^NSEI", BANKNIFTY: "^NSEBANK", FINNIFTY: "NIFTY_FIN_SERVICE.NS", MIDCPNIFTY: "NIFTY_MID_SELECT.NS",
  SENSEX: "^BSESN", BANKEX: "BSE-BANK.BO", INDIAVIX: "^INDIAVIX",
};
const INTRADAY_DAYS: Record<number, number> = { 1: 7, 5: 59, 15: 59, 30: 59, 60: 700 };
const TTL = 20_000;
const NEEDS_BROKER = "a connected Dhan account: the free delayed feed carries index and share prices only";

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

  constructor(public instruments: Instruments, private fetchFn: typeof fetch = (input, init) => fetch(input, init), private now: () => number = Date.now) {}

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

  expiries(): Promise<string[]> {
    return Promise.reject(new DataError(`Option expiries need ${NEEDS_BROKER}.`));
  }
  optionChain(): Promise<OptionChain> {
    return Promise.reject(new DataError(`The option chain needs ${NEEDS_BROKER}.`));
  }
  funds(): Promise<J> {
    return Promise.reject(new DataError(`Broker funds need ${NEEDS_BROKER}.`));
  }
  margin(): Promise<J> {
    return Promise.reject(new DataError(`Broker margin needs ${NEEDS_BROKER}.`));
  }
}
