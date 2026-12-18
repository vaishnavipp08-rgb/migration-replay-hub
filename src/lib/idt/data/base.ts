/* eslint-disable @typescript-eslint/no-explicit-any */
// Provider-neutral market data types and the parsing of Dhan payloads (shared by the live and demo providers).
import type { ChainRow, OptionChain, OptionQuote } from "../engine/fno";
import type { Bar } from "../engine/indicators";
import type { J } from "../engine/util";
import type { Instruments } from "./instruments";

export interface Instrument {
  symbol: string; // e.g. NIFTY, RELIANCE, "NIFTY 2026-11-03 26000 CE"
  security_id: string;
  exchange_segment: string; // IDX_I, NSE_EQ, NSE_FNO, BSE_EQ, BSE_FNO
  instrument: string; // INDEX, EQUITY, FUTIDX, OPTIDX, FUTSTK, OPTSTK
  lot_size: number;
  tick_size: number;
  trading_symbol: string;
  underlying: string | null;
  expiry: string | null;
  strike: number | null;
  option_type: string | null;
}

export const isOption = (i: Instrument) => i.option_type === "CE" || i.option_type === "PE";
export const isFuture = (i: Instrument) => i.instrument.startsWith("FUT");

export interface Quote {
  symbol: string;
  ltp: number;
  open: number;
  high: number;
  low: number;
  close: number; // previous close
  ts: number | null;
}

export interface MarketData {
  instruments: Instruments;
  /** True when the provider may be asked for several series at once (no per-call spacing rule). */
  parallel?: boolean;
  candles(symbol: string, interval: number | string, start: string, end: string): Promise<Bar[]>;
  quote(symbols: string[]): Promise<Record<string, Quote>>;
  expiries(underlying: string): Promise<string[]>;
  optionChain(underlying: string, expiry: string): Promise<OptionChain>;
  funds(): Promise<J>;
  margin(legs: J[]): Promise<J>;
  instrument(symbol: string): Promise<Instrument>;
}

/** Dhan returns parallel arrays keyed open/high/low/close/volume/timestamp/open_interest. */
export function parseCandles(payload: J): Bar[] {
  const data = payload?.data ?? payload ?? {};
  const ts: number[] = data.timestamp ?? [];
  const bars: Bar[] = ts.map((t, i) => ({
    t: Number(t) * 1000, open: Number(data.open[i]), high: Number(data.high[i]), low: Number(data.low[i]),
    close: Number(data.close[i]), volume: Number(data.volume?.[i] ?? 0), oi: Number(data.open_interest?.[i] ?? 0),
  }));
  return bars.sort((a, b) => a.t - b.t);
}

function opt(raw: J): OptionQuote | null {
  if (!raw) return null;
  const greeks = raw.greeks ?? {};
  const n = (v: unknown) => Number(v || 0);
  return {
    ltp: n(raw.last_price), iv: n(raw.implied_volatility), oi: Math.trunc(n(raw.oi)), prev_oi: Math.trunc(n(raw.previous_oi)),
    volume: Math.trunc(n(raw.volume)), prev_close: n(raw.previous_close_price), delta: n(greeks.delta), gamma: n(greeks.gamma),
    theta: n(greeks.theta), vega: n(greeks.vega), bid: n(raw.top_bid_price), ask: n(raw.top_ask_price),
    security_id: String(raw.security_id || ""),
  };
}

export function parseChain(payload: J, underlying: string, expiry: string, ts: number | null): OptionChain {
  const data = payload?.data ?? payload ?? {};
  const rows: ChainRow[] = Object.entries(data.oc ?? {}).map(([k, v]: [string, J]) => ({ strike: Number(k), ce: opt(v?.ce), pe: opt(v?.pe) }));
  rows.sort((a, b) => a.strike - b.strike);
  return { underlying, expiry, spot: Number(data.last_price || 0), rows, ts };
}
