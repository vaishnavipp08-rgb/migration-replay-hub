/* eslint-disable @typescript-eslint/no-explicit-any */
// Demo provider reading recorded Dhan-format files. Layout:
//   scrip-master.csv
//   candles/<SYMBOL>_<interval>.json      Dhan charts payload (spaces in symbol -> _)
//   chains/<UNDERLYING>_<YYYY-MM-DD>.json Dhan optionchain payload
//   expiries/<UNDERLYING>.json            {"data": ["YYYY-MM-DD", ...]}
//   quotes.json, funds.json, margin.json, nse/*
import type { OptionChain } from "../engine/fno";
import type { Bar } from "../engine/indicators";
import { indexInfo } from "../engine/market";
import { DataError, dateOf, parseIso, type J } from "../engine/util";
import { parseCandles, parseChain, type Instrument, type MarketData, type Quote } from "./base";
import { Instruments, partition } from "./instruments";

/** Returns the text of one demo file, or throws a DataError when it does not exist. */
export type FixtureLoader = (rel: string) => Promise<string>;

const key = (symbol: string) => symbol.toUpperCase().replace(/ /g, "_").replace(/:/g, "_");

export class FixtureData implements MarketData {
  instruments: Instruments;
  private master: Promise<Map<string, unknown[]>> | null = null;
  private candleCache = new Map<string, Promise<Bar[]>>();

  constructor(private load: FixtureLoader, indexOverrides: Record<string, number> = {}) {
    this.instruments = new Instruments(async (k) => {
      this.master ??= this.load("scrip-master.csv").then(partition);
      return (await this.master).get(k) ?? [];
    }, indexOverrides);
  }

  private async json(rel: string): Promise<J> {
    return JSON.parse(await this.load(rel));
  }

  instrument(symbol: string): Promise<Instrument> {
    return this.instruments.resolve(symbol);
  }

  async candles(symbol: string, interval: number | string, start: string, end: string): Promise<Bar[]> {
    const rel = `candles/${key(symbol)}_${String(interval).toUpperCase()}.json`;
    if (!this.candleCache.has(rel)) this.candleCache.set(rel, this.json(rel).then(parseCandles));
    const bars = await (this.candleCache.get(rel) as Promise<Bar[]>);
    return bars.filter((b) => {
      const d = dateOf(b.t);
      return d >= start && d <= end;
    });
  }

  async quote(symbols: string[]): Promise<Record<string, Quote>> {
    const raw = await this.json("quotes.json");
    const out: Record<string, Quote> = {};
    for (const s of symbols) {
      const q = raw[s.toUpperCase()];
      if (q) out[s] = { symbol: s, ltp: q.ltp, open: q.open ?? 0, high: q.high ?? 0, low: q.low ?? 0, close: q.close ?? 0,
                        ts: q.ts ? parseIso(q.ts) : null };
    }
    return out;
  }

  async expiries(underlying: string): Promise<string[]> {
    return [...((await this.json(`expiries/${key(underlying)}.json`)).data as string[])].sort();
  }

  async optionChain(underlying: string, expiry: string): Promise<OptionChain> {
    const name = indexInfo(underlying)?.name ?? underlying.toUpperCase();
    const payload = await this.json(`chains/${name}_${expiry}.json`);
    return parseChain(payload, name, expiry, payload.ts ? parseIso(payload.ts) : Date.now());
  }

  funds(): Promise<J> {
    return this.json("funds.json");
  }

  margin(): Promise<J> {
    return this.json("margin.json");
  }
}

export function missing(rel: string): DataError {
  return new DataError(`demo data missing: ${rel}`);
}
