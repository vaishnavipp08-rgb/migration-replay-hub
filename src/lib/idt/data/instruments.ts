/* eslint-disable @typescript-eslint/no-explicit-any */
// Dhan scrip master: resolves human symbols to security ids, lot sizes, ticks and expiries.
// Symbol grammar:
//   NIFTY, BANKNIFTY, SENSEX ...          index (registry, overridable)
//   RELIANCE  /  BSE:RELIANCE             cash equity (NSE by default)
//   NIFTY FUT  /  NIFTY FUT 2026-11-24    nearest or given future
//   NIFTY 2026-11-03 26000 CE             option
import { indexInfo } from "../engine/market";
import { DataError } from "../engine/util";
import type { Instrument } from "./base";

/** One line of the scrip master, reduced to what the app reads. Kept as a tuple so the cached copy stays small. */
export type Row = [
  exch: string, seg: string, id: string, instr: string, sym: string, expiry: string | null,
  strike: number, opt: string | null, lot: number, tick: number, series: string,
];

const SEGMENTS: Record<string, string> = { "NSE:E": "NSE_EQ", "BSE:E": "BSE_EQ", "NSE:D": "NSE_FNO", "BSE:D": "BSE_FNO", "NSE:I": "IDX_I", "BSE:I": "IDX_I" };

export const underlyingOf = (tradingSymbol: string) => tradingSymbol.split("-")[0]!.toUpperCase();

/** Which cache bucket a row belongs to: all cash equities of an exchange, or one underlying's derivatives. */
export function keyOf(row: Row): string | null {
  if (row[1] === "E") return `E:${row[0]}`;
  if (row[1] === "D") return `D:${row[0]}:${underlyingOf(row[4])}`;
  return null;
}

export function splitCsvLine(line: string): string[] {
  if (!line.includes('"')) return line.split(",");
  const out: string[] = [];
  let cur = "";
  let quoted = false;
  for (const ch of line) {
    if (ch === '"') quoted = !quoted;
    else if (ch === "," && !quoted) { out.push(cur); cur = ""; } else cur += ch;
  }
  out.push(cur);
  return out;
}

/** Turns scrip-master lines into rows. Feed it the header first; it remembers the column positions. */
export function rowReader(): (line: string) => Row | null {
  let col: Record<string, number> | null = null;
  return (line) => {
    const cells = splitCsvLine(line.replace(/\r$/, ""));
    if (!col) {
      col = {};
      cells.forEach((c, i) => { col![c.trim()] = i; });
      return null;
    }
    const get = (name: string) => (cells[col![name] ?? -1] ?? "").trim();
    const seg = get("SEM_SEGMENT");
    if (seg !== "E" && seg !== "D") return null;
    const expiry = get("SEM_EXPIRY_DATE").slice(0, 10);
    const opt = get("SEM_OPTION_TYPE");
    return [
      get("SEM_EXM_EXCH_ID"), seg, String(Math.trunc(Number(get("SEM_SMST_SECURITY_ID")))), get("SEM_INSTRUMENT_NAME"),
      get("SEM_TRADING_SYMBOL").toUpperCase(), /^\d{4}-\d{2}-\d{2}$/.test(expiry) ? expiry : null,
      Number(get("SEM_STRIKE_PRICE") || 0), opt === "CE" || opt === "PE" ? opt : null,
      Math.trunc(Number(get("SEM_LOT_UNITS") || 1)) || 1, Number(get("SEM_TICK_SIZE") || 0), get("SEM_SERIES"),
    ];
  };
}

/** Groups a whole (small) scrip master by cache bucket; `FNO` lists the NSE stocks that have options. */
export function partition(csv: string): Map<string, unknown[]> {
  const read = rowReader();
  const out = new Map<string, unknown[]>();
  const fno = new Set<string>();
  for (const line of csv.split("\n")) {
    if (!line.trim()) continue;
    const row = read(line);
    const key = row && keyOf(row);
    if (!row || !key) continue;
    if (!out.has(key)) out.set(key, []);
    out.get(key)!.push(row);
    if (row[1] === "D" && row[3] === "OPTSTK" && row[0] === "NSE") fno.add(underlyingOf(row[4]));
  }
  out.set("FNO", [...fno].sort());
  return out;
}

const byExpiry = (a: Row, b: Row) => (a[5] ?? "9999").localeCompare(b[5] ?? "9999");

export class Instruments {
  private cache = new Map<string, Promise<unknown[]>>();

  constructor(private load: (key: string) => Promise<unknown[]>, public indexOverrides: Record<string, number> = {},
              private today: () => string = () => new Date().toISOString().slice(0, 10)) {}

  private rows(key: string): Promise<Row[]> {
    if (!this.cache.has(key)) this.cache.set(key, this.load(key));
    return this.cache.get(key) as Promise<Row[]>;
  }

  private toInstrument(row: Row, symbol: string): Instrument {
    const [exch, seg, id, instr, sym, expiry, strike, opt, lot, tick] = row;
    return {
      symbol, security_id: id, exchange_segment: SEGMENTS[`${exch}:${seg}`] ?? "NSE_EQ", instrument: instr, lot_size: lot || 1,
      tick_size: (tick || 0.05) / (tick >= 5 ? 100 : 1), trading_symbol: sym, underlying: underlyingOf(sym), expiry,
      strike: strike > 0 ? strike : null, option_type: opt,
    };
  }

  async resolve(symbol: string): Promise<Instrument> {
    let text = symbol.toUpperCase().split(/\s+/).filter(Boolean).join(" ");
    let exchange = "NSE";
    if (text.includes(":")) {
      const i = text.indexOf(":");
      exchange = text.slice(0, i);
      text = text.slice(i + 1);
    }
    const parts = text.split(" ");
    const info = indexInfo(text, this.indexOverrides);
    if (info && parts.length <= 2 && !parts.includes("FUT")) {
      return { symbol: info.name, security_id: String(info.security_id), exchange_segment: "IDX_I", instrument: "INDEX",
               lot_size: info.fno_segment ? await this.lotSize(info.name) : 1, tick_size: 0.05, trading_symbol: "",
               underlying: info.name, expiry: null, strike: null, option_type: null };
    }
    const und = indexInfo(parts[0] ?? "");
    const undName = und ? und.name : (parts[0] ?? "");
    const d = await this.rows(`D:${und ? und.exchange : exchange}:${undName}`);

    if (parts.length >= 2 && parts[1] === "FUT") {
      let futs = d.filter((r) => r[3].startsWith("FUT")).sort(byExpiry);
      if (parts.length >= 3) futs = futs.filter((r) => r[5] === parts[2]);
      else {
        const today = this.today();
        const upcoming = futs.filter((r) => r[5] !== null && r[5] >= today);
        if (upcoming.length) futs = upcoming;
      }
      if (!futs[0]) throw new DataError(`No future found for ${symbol}`);
      return this.toInstrument(futs[0], text);
    }

    if (parts.length === 4 && (parts[3] === "CE" || parts[3] === "PE")) {
      const strike = Number(parts[2]);
      const row = d.find((r) => r[5] === parts[1] && r[7] === parts[3] && Math.abs(r[6] - strike) < 1e-6);
      if (!row) throw new DataError(`No option contract ${symbol} in the instrument list`);
      return this.toInstrument(row, text);
    }

    let eq = (await this.rows(`E:${exchange}`)).filter((r) => r[4] === text);
    if (eq.some((r) => r[10] === "EQ")) eq = eq.filter((r) => r[10] === "EQ");
    if (!eq[0]) throw new DataError(`Unknown symbol ${symbol}. Use e.g. RELIANCE, NIFTY, 'NIFTY FUT' or 'NIFTY 2026-11-03 26000 CE'`);
    return this.toInstrument(eq[0], exchange === "NSE" ? text : `${exchange}:${text}`);
  }

  async lotSize(underlying: string): Promise<number> {
    const info = indexInfo(underlying);
    const name = info ? info.name : underlying.toUpperCase();
    let d = await this.rows(`D:${info ? info.exchange : "NSE"}:${name}`);
    if (!d.length && !info) d = await this.rows(`D:BSE:${name}`);
    if (!d.length) return 1;
    const today = this.today();
    const upcoming = d.filter((r) => r[5] !== null && r[5] >= today);
    const row = [...(upcoming.length ? upcoming : d)].sort(byExpiry)[0] as Row;
    return row[8] || 1;
  }

  /** Every listed option contract of an underlying, from the exchange contract list. */
  async optionRows(underlying: string): Promise<Row[]> {
    const info = indexInfo(underlying);
    const name = info ? info.name : underlying.toUpperCase();
    let d = await this.rows(`D:${info ? info.exchange : "NSE"}:${name}`);
    if (!d.length && !info) d = await this.rows(`D:BSE:${name}`);
    return d.filter((r) => r[7] === "CE" || r[7] === "PE");
  }

  async fnoStocks(): Promise<string[]> {
    return (await this.load("FNO")) as string[];
  }
}
