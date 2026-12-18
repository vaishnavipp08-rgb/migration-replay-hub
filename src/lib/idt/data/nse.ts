/* eslint-disable @typescript-eslint/no-explicit-any */
// Public NSE endpoints: corporate announcements, F&O ban list, bulk/block deals, insider (PIT) disclosures and
// quarterly results. These are unofficial JSON endpoints behind nseindia.com. They need a cookie handshake with a
// browser-like User-Agent and may rate limit or change shape; every caller degrades independently of the trading tools.
import { DataError, addDays, dateOf, type J } from "../engine/util";

const HOME = "https://www.nseindia.com";
const BAN_CSV = "https://nsearchives.nseindia.com/content/fo/fo_secban.csv";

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
    try {
      const resp = await this.fetchFn(HOME, { headers: this.headers(), signal: AbortSignal.timeout(15_000) });
      this.cookie = resp.headers.getSetCookie().map((c) => c.split(";")[0]).join("; ");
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

  async results(symbol: string): Promise<J[]> {
    const data = await this.get("results", `${HOME}/api/results-comparision`, { symbol: symbol.toUpperCase() });
    const rows: J[] = Array.isArray(data) ? data : (data?.resCmpData ?? []);
    return rows.map(normaliseResult);
  }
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
