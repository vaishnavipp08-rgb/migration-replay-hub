/* eslint-disable @typescript-eslint/no-explicit-any */
// Dhan v2 REST adapter (market data, funds, margin). Read-only: no order endpoints are used.
import type { OptionChain } from "../engine/fno";
import type { Bar } from "../engine/indicators";
import { indexInfo } from "../engine/market";
import { DataError, addDays, type J } from "../engine/util";
import { isFuture, isOption, parseCandles, parseChain, type Instrument, type MarketData, type Quote } from "./base";
import type { Instruments } from "./instruments";

const BASE = "https://api.dhan.co/v2";

// Minimum spacing between calls per endpoint family (ms), per Dhan docs.
const SPACING: Record<string, number> = { optionchain: 3000, marketfeed: 1000, charts: 250, other: 250 };
const lastCall = new Map<string, number>();

const SETUP_HELP = (msg: string) => `Dhan data access failed: ${msg}\n` +
  "Reconnect with today's TOTP in Settings. It needs your Dhan client ID and PIN saved in this project's secrets and TOTP " +
  "enabled on web.dhan.co. Market data APIs need a Dhan data subscription.";
const AUTH_CODES = new Set(["806", "807", "808", "809", "810", "DH-901", "DH-902"]);
const RETRY_CODES = new Set(["805", "DH-904"]);

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function errorCode(p: J): string {
  if (!p || typeof p !== "object") return "";
  if (p.errorCode) return String(p.errorCode);
  if (p.status === "failure" && p.data && typeof p.data === "object") return Object.keys(p.data)[0] ?? "";
  return "";
}

function errorMessage(p: J): string {
  if (!p || typeof p !== "object") return "";
  if (p.errorMessage) return String(p.errorMessage);
  if (p.status === "failure" && p.data && typeof p.data === "object") {
    return Object.entries(p.data).map(([k, v]) => `${k}: ${v}`).join("; ");
  }
  return "";
}

const dhanProduct = (product: string) => ({ MIS: "INTRADAY", NRML: "MARGIN", CNC: "CNC" })[product.toUpperCase()] ?? product.toUpperCase();

export class DhanData implements MarketData {
  constructor(public instruments: Instruments, private credentials: () => Promise<[string, string]>,
              private fetchFn: typeof fetch = (input, init) => fetch(input, init), private pause: (ms: number) => Promise<unknown> = sleep) {}

  private async throttle(path: string): Promise<void> {
    const family = Object.keys(SPACING).find((k) => path.startsWith(`/${k}`)) ?? "other";
    const wait = (SPACING[family] as number) - (Date.now() - (lastCall.get(family) ?? 0));
    if (wait > 0) await this.pause(wait);
    lastCall.set(family, Date.now());
  }

  private async call(method: string, path: string, body?: J): Promise<J> {
    const [clientId, token] = await this.credentials();
    for (let attempt = 0; attempt < 4; attempt++) {
      await this.throttle(path);
      let resp: Response;
      try {
        resp = await this.fetchFn(BASE + path, {
          method, headers: { "access-token": token, "client-id": clientId, Accept: "application/json", "Content-Type": "application/json" },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(30_000),
        });
      } catch (exc) {
        throw new DataError(`Could not reach Dhan: ${exc instanceof Error ? exc.message : String(exc)}`);
      }
      const text = await resp.text();
      let payload: J = {};
      try {
        payload = JSON.parse(text);
      } catch {
        payload = {};
      }
      const code = errorCode(payload);
      if (resp.status === 429 || RETRY_CODES.has(code)) {
        await this.pause(2 ** attempt * 1000);
        continue;
      }
      if (AUTH_CODES.has(code) || resp.status === 401 || resp.status === 403) {
        throw new DataError(SETUP_HELP(errorMessage(payload) || `HTTP ${resp.status}`));
      }
      if (resp.status >= 400 || code) throw new DataError(`Dhan ${path} failed: ${errorMessage(payload) || text.slice(0, 200)}`);
      return payload;
    }
    throw new DataError(`Dhan ${path}: rate limited after retries`);
  }

  instrument(symbol: string): Promise<Instrument> {
    return this.instruments.resolve(symbol);
  }

  async candles(symbol: string, interval: number | string, start: string, end: string): Promise<Bar[]> {
    const inst = await this.instrument(symbol);
    const base = { securityId: inst.security_id, exchangeSegment: inst.exchange_segment, instrument: inst.instrument,
                   oi: isOption(inst) || isFuture(inst) };
    if (String(interval).toUpperCase() === "D") {
      return parseCandles(await this.call("POST", "/charts/historical", { ...base, expiryCode: 0, fromDate: start, toDate: addDays(end, 1) }));
    }
    const out: Bar[] = [];
    for (let cursor = start; cursor <= end;) { // intraday history is limited to 90 days per call
      const chunkEnd = addDays(cursor, 89) < end ? addDays(cursor, 89) : end;
      const body = { ...base, interval: String(Math.trunc(Number(interval))), fromDate: `${cursor} 09:00:00`, toDate: `${chunkEnd} 15:30:00` };
      out.push(...parseCandles(await this.call("POST", "/charts/intraday", body)));
      cursor = addDays(chunkEnd, 1);
    }
    return out.sort((a, b) => a.t - b.t);
  }

  async quote(symbols: string[]): Promise<Record<string, Quote>> {
    const insts: [string, Instrument][] = [];
    for (const s of symbols) insts.push([s, await this.instrument(s)]);
    const body: Record<string, number[]> = {};
    for (const [, inst] of insts) (body[inst.exchange_segment] ??= []).push(Number(inst.security_id));
    const data = (await this.call("POST", "/marketfeed/ohlc", body)).data ?? {};
    const stamp = Date.now();
    const out: Record<string, Quote> = {};
    for (const [sym, inst] of insts) {
      const raw = data[inst.exchange_segment]?.[inst.security_id];
      if (raw) {
        const o = raw.ohlc ?? {};
        out[sym] = { symbol: sym, ltp: Number(raw.last_price), open: Number(o.open ?? 0), high: Number(o.high ?? 0),
                     low: Number(o.low ?? 0), close: Number(o.close ?? 0), ts: stamp };
      }
    }
    return out;
  }

  private async underlyingBody(underlying: string): Promise<J> {
    const info = indexInfo(underlying, this.instruments.indexOverrides);
    if (info) return { UnderlyingScrip: info.security_id, UnderlyingSeg: "IDX_I" };
    const inst = await this.instrument(underlying);
    return { UnderlyingScrip: Number(inst.security_id), UnderlyingSeg: inst.exchange_segment };
  }

  async expiries(underlying: string): Promise<string[]> {
    const data = (await this.call("POST", "/optionchain/expirylist", await this.underlyingBody(underlying))).data ?? [];
    return [...(data as string[])].sort();
  }

  async optionChain(underlying: string, expiry: string): Promise<OptionChain> {
    const body = { ...(await this.underlyingBody(underlying)), Expiry: expiry };
    const name = indexInfo(underlying)?.name ?? underlying.toUpperCase();
    return parseChain(await this.call("POST", "/optionchain", body), name, expiry, Date.now());
  }

  async funds(): Promise<J> {
    const raw = await this.call("GET", "/fundlimit");
    // Dhan spells the field "availabelBalance".
    return { available: Number(raw.availabelBalance ?? raw.availableBalance ?? 0), utilized: Number(raw.utilizedAmount ?? 0) };
  }

  /** legs: [{symbol, side BUY|SELL, quantity, price, product}] -> total margin incl. hedge benefit. */
  async margin(legs: J[]): Promise<J> {
    const scripts: J[] = [];
    for (const leg of legs) {
      const inst = await this.instrument(leg.symbol);
      scripts.push({ exchangeSegment: inst.exchange_segment, transactionType: leg.side, quantity: Math.trunc(leg.quantity),
                     productType: dhanProduct(leg.product ?? "MIS"), securityId: inst.security_id, price: Number(leg.price ?? 0) });
    }
    try {
      const raw = await this.call("POST", "/margincalculator/multi", { includePosition: false, includeOrders: false, scripts });
      return { total: Number(raw.total_margin || 0), span: Number(raw.span_margin || 0), exposure: Number(raw.exposure_margin || 0),
               source: "dhan-multi" };
    } catch (exc) {
      if (!(exc instanceof DataError)) throw exc;
      const [clientId] = await this.credentials();
      let total = 0;
      for (const s of scripts) { // no hedge benefit when summing single-order margins
        total += Number((await this.call("POST", "/margincalculator", { ...s, dhanClientId: clientId })).totalMargin || 0);
      }
      return { total, source: "dhan-single-sum" };
    }
  }
}
