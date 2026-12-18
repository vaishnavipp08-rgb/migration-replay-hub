/* eslint-disable @typescript-eslint/no-explicit-any */
// Public NSE endpoints: corporate announcements, F&O ban list, bulk/block deals, insider (PIT) disclosures and
// quarterly results. These are unofficial JSON endpoints behind nseindia.com. They need a cookie handshake with a
// browser-like User-Agent and may rate limit or change shape; every caller degrades independently of the trading tools.
import type { ChainRow, OptionChain, OptionQuote } from "../engine/fno";
import { DataError, addDays, at, dateOf, type J } from "../engine/util";

const HOME = "https://www.nseindia.com";
const BAN_CSV = "https://nsearchives.nseindia.com/content/fo/fo_secban.csv";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** 2026-12-22 -> 22-Dec-2026, the way NSE writes expiry dates. */
export const nseDate = (d: string) => `${d.slice(8, 10)}-${MONTHS[Number(d.slice(5, 7)) - 1]}-${d.slice(0, 4)}`;

// The site's cookies are shared between requests for a few minutes so each call does not repeat the handshake.
let sharedCookie: { value: string; at: number } | null = null;
const COOKIE_TTL = 4 * 60_000;

const ddmmyyyy = (d: string) => `${d.slice(8, 10)}-${d.slice(5, 7)}-${d.slice(0, 4)}`;

export class NSE {
  private cookie: string | null = null;

  /** `fixture` returns recorded text for a named endpoint (demo mode); otherwise the live site is called. */
  constructor(private userAgent: string, private fixture: ((file: string) => Promise<string>) | null = null,
              private fetchFn: typeof fetch = (input, init) => fetch(input, init), private today: () => string = () => dateOf(Date.now())) {}

  private headers(): Record<string, string> {
    return { "User-Agent": this.userAgent, Accept: "application/json, text/plain, */*", "Accept-Language": "en-US,en;q=0.9",
             Referer: `${HOME}/`, ...(this.cookie ? { Cookie: this.cookie } : {}) };
  }

  private async prime(): Promise<void> {
    if (this.cookie !== null) return;
    if (sharedCookie && Date.now() - sharedCookie.at < COOKIE_TTL) {
      this.cookie = sharedCookie.value;
      return;
    }
    try {
      const resp = await this.fetchFn(HOME, { headers: this.headers(), signal: AbortSignal.timeout(15_000) });
      this.cookie = resp.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
      if (this.cookie) sharedCookie = { value: this.cookie, at: Date.now() };
    } catch (exc) {
      throw new DataError(`NSE handshake failed: ${exc instanceof Error ? exc.message : String(exc)}`);
    }
  }

  private async get(name: string, url: string, params: Record<string, string> | null, raw = false): Promise<J> {
    if (this.fixture) {
      const text = await this.fixture(`${name}.${raw ? "txt" : "json"}`);
      return raw ? text : JSON.parse(text);
    }
    await this.prime();
    let resp: Response;
    try {
      const full = params ? `${url}?${new URLSearchParams(params)}` : url;
      resp = await this.fetchFn(full, { headers: this.headers(), signal: AbortSignal.timeout(20_000) });
    } catch (exc) {
      throw new DataError(`NSE request failed: ${exc instanceof Error ? exc.message : String(exc)}`);
    }
    if (resp.status === 401 || resp.status === 403) {
      sharedCookie = null;
      this.cookie = null;
    }
    if (resp.status !== 200) throw new DataError(`NSE ${name}: HTTP ${resp.status} (endpoint may be rate limited or changed)`);
    const text = await resp.text();
    if (raw) return text;
    try {
      return JSON.parse(text);
    } catch {
      throw new DataError(`NSE ${name}: unexpected response (endpoint may be rate limited or changed)`);
    }
  }

  private range(days: number, symbol?: string | null): Record<string, string> {
    const today = this.today();
    return { index: "equities", from_date: ddmmyyyy(addDays(today, -days)), to_date: ddmmyyyy(today),
             ...(symbol ? { symbol: symbol.toUpperCase() } : {}) };
  }

  async announcements(symbol: string | null = null, days = 1): Promise<J[]> {
    const data = await this.get("announcements", `${HOME}/api/corporate-announcements`, this.range(days, symbol));
    const rows: J[] = Array.isArray(data) ? data : (data?.data ?? []);
    return rows.map((r) => ({ symbol: r.symbol ?? null, company: r.sm_name ?? null, subject: r.desc ?? null,
      detail: r.attchmntText ?? null, time: r.an_dt || r.sort_date || null, attachment: r.attchmntFile ?? null }));
  }

  async banList(): Promise<string[]> {
    const text: string = await this.get("fo_secban", BAN_CSV, null, true);
    const out: string[] = [];
    for (const line of text.split("\n")) {
      const row = line.split(",");
      if (row.length >= 2 && /^\d+$/.test((row[0] ?? "").trim())) out.push((row[1] ?? "").trim().toUpperCase());
    }
    return out;
  }

  async largeDeals(): Promise<Record<string, J[]>> {
    const data = await this.get("large_deals", `${HOME}/api/snapshot-capital-market-largedeal`, null);
    const fields = ["date", "symbol", "name", "clientName", "buySell", "qty", "watp", "remarks"];
    const pick = (kind: string) => ((data?.[`${kind.toUpperCase()}_DEALS_DATA`] ?? []) as J[])
      .map((r) => Object.fromEntries(fields.map((k) => [k, r[k] ?? null])));
    return { bulk: pick("bulk"), block: pick("block") };
  }

  async insider(symbol: string | null = null, days = 30): Promise<J[]> {
    const data = await this.get("insider", `${HOME}/api/corporates-pit`, this.range(days, symbol));
    const rows: J[] = Array.isArray(data) ? data : (data?.data ?? []);
    return rows.map((r) => ({ symbol: r.symbol ?? null, person: r.acqName ?? null, category: r.personCategory ?? null,
      type: r.tdpTransactionType ?? null, security: r.secType ?? null, quantity: r.secAcq ?? null, value: r.secVal ?? null,
      mode: r.acqMode ?? null, from: r.acqfromDt ?? null, to: r.acqtoDt ?? null, intimated: r.intimDt ?? null }));
  }

  /** The raw option-chain answer for one expiry: the current endpoint first, the older one if that fails. */
  async optionChainRaw(symbol: string, expiry: string, index: boolean): Promise<J> {
    const sym = symbol.toUpperCase();
    try {
      return await this.get("option_chain", `${HOME}/api/option-chain-v3`, { type: index ? "Indices" : "Equity", symbol: sym, expiry: nseDate(expiry) });
    } catch (e) {
      if (!(e instanceof DataError)) throw e;
      return this.get("option_chain", `${HOME}/api/option-chain-${index ? "indices" : "equities"}`, { symbol: sym });
    }
  }

  /** Market option chain (premiums, IV, open interest) as published on the NSE website. No Greeks: the caller derives them. */
  async optionChain(symbol: string, expiry: string, index: boolean): Promise<OptionChain> {
    return parseNseChain(await this.optionChainRaw(symbol, expiry, index), symbol.toUpperCase(), expiry);
  }

  async results(symbol: string): Promise<J[]> {
    const data = await this.get("results", `${HOME}/api/results-comparision`, { symbol: symbol.toUpperCase() });
    const rows: J[] = Array.isArray(data) ? data : (data?.resCmpData ?? []);
    return rows.map(normaliseResult);
  }
}

function nseQuote(raw: J): OptionQuote | null {
  if (!raw || typeof raw !== "object") return null;
  const n = (v: unknown) => (Number.isFinite(Number(v)) ? Number(v) : 0);
  const ltp = n(raw.lastPrice);
  const oi = Math.trunc(n(raw.openInterest));
  return { ltp, iv: n(raw.impliedVolatility), oi, prev_oi: oi - Math.trunc(n(raw.changeinOpenInterest)), volume: Math.trunc(n(raw.totalTradedVolume)),
           prev_close: ltp ? ltp - n(raw.change) : 0, delta: 0, gamma: 0, theta: 0, vega: 0,
           bid: n(raw.buyPrice1 ?? raw.bidprice), ask: n(raw.sellPrice1 ?? raw.askPrice), security_id: "" };
}

/** "18-Dec-2026 14:30:00" (IST) -> epoch ms, or null. */
function nseTime(text: unknown): number | null {
  const m = /^(\d{2})-([A-Za-z]{3})-(\d{4}) (\d{2}:\d{2})/.exec(String(text ?? ""));
  if (!m) return null;
  const month = MONTHS.findIndex((x) => x.toLowerCase() === m[2]!.toLowerCase());
  return month < 0 ? null : at(`${m[3]}-${String(month + 1).padStart(2, "0")}-${m[1]}`, m[4]!);
}

/** Keeps the rows of one expiry. Rows that name another expiry are dropped; rows that name none are kept. */
export function parseNseChain(body: J, underlying: string, expiry: string): OptionChain {
  const want = nseDate(expiry).toUpperCase();
  const all: J[] = body?.records?.data ?? body?.filtered?.data ?? [];
  const rows: ChainRow[] = [];
  for (const r of Array.isArray(all) ? all : []) {
    const named = r?.expiryDates ?? r?.expiryDate ?? r?.CE?.expiryDate ?? r?.PE?.expiryDate;
    if (typeof named === "string" && named && named.toUpperCase() !== want) continue;
    const strike = Number(r?.strikePrice);
    if (!(strike > 0)) continue;
    const ce = nseQuote(r.CE);
    const pe = nseQuote(r.PE);
    if (ce || pe) rows.push({ strike, ce, pe });
  }
  rows.sort((a, b) => a.strike - b.strike);
  const spot = Number(body?.records?.underlyingValue ?? all[0]?.CE?.underlyingValue ?? all[0]?.PE?.underlyingValue ?? 0);
  return { underlying, expiry, spot: Number.isFinite(spot) ? spot : 0, rows, ts: nseTime(body?.records?.timestamp), source: "nse" };
}

function pick(row: J, ...needles: string[]): number | null {
  for (const [k, value] of Object.entries(row)) {
    if (needles.every((n) => k.toLowerCase().includes(n))) {
      const v = value === null || value === "" ? NaN : Number(value);
      if (Number.isFinite(v)) return v;
    }
  }
  return null;
}

/** Result field names vary across filings; match them by keyword. */
function normaliseResult(r: J): J {
  return {
    period_end: r.re_to_dt || r.toDate || null,
    revenue: pick(r, "net_sale") || pick(r, "revenue") || pick(r, "total_inc"),
    net_profit: pick(r, "net_profit") || pick(r, "pro_loss_aft_tax"),
    eps: pick(r, "basic_eps") || pick(r, "eps"),
    consolidated: r.re_res_type || r.consolidated || null,
  };
}
