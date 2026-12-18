/* eslint-disable @typescript-eslint/no-explicit-any */
// Option chains without a broker: the NSE website reader and the estimated (model) chain used when it does not answer.
import { describe, expect, it } from "vitest";
import { Instruments, type Row } from "@/lib/idt/data/instruments";
import { NSE, nseDate, parseNseChain } from "@/lib/idt/data/nse";
import { YahooData, realisedVol } from "@/lib/idt/data/yahoo";
import { DEFAULTS } from "@/lib/idt/engine/config";
import * as fno from "@/lib/idt/engine/fno";
import { yearsToExpiry } from "@/lib/idt/engine/market";
import { MemoryStore } from "@/lib/idt/engine/memoryStore";
import * as svc from "@/lib/idt/engine/service";
import { DataError, at } from "@/lib/idt/engine/util";

const NOW = at("2026-12-18", "11:00");
const EXPIRY = "2026-12-22";
const SPOT = 26000;
const VIX = 12;

const contract = (expiry: string, strike: number, kind: string, id: string): Row =>
  ["NSE", "D", id, "OPTIDX", `NIFTY-X-${strike}-${kind}`, expiry, strike, kind, 65, 5, ""];
const ROWS: Row[] = [
  contract("2026-12-15", 26000, "CE", "1"), // already expired
  ...[25900, 26000, 26100].flatMap((k, i) => [contract(EXPIRY, k, "CE", `1${i}`), contract(EXPIRY, k, "PE", `2${i}`)]),
  contract("2026-12-29", 26000, "CE", "30"),
];
const instruments = () => new Instruments(async (key) => (key === "D:NSE:NIFTY" ? ROWS : []), {}, () => "2026-12-18");

/** A stand-in for the delayed price feed: NIFTY at 26,000 and India VIX at 12. */
const feed = (async (input: any) => {
  const url = String(input);
  const price = url.includes("INDIAVIX") ? VIX : SPOT;
  return new Response(JSON.stringify({ chart: { result: [{ meta: { regularMarketPrice: price, previousClose: price, regularMarketTime: NOW / 1000 },
                                                             timestamp: [], indicators: { quote: [{}] } }], error: null } }), { status: 200 });
}) as typeof fetch;

const nseStub = (answer: () => Promise<fno.OptionChain>) => ({ optionChain: answer }) as unknown as NSE;
const provider = (nse: NSE | null, now = NOW) => new YahooData(instruments(), feed, () => now, { nse, riskFree: 0.065 });

describe("NSE option chain reader", () => {
  it("writes expiry dates the way NSE does", () => {
    expect(nseDate("2026-12-22")).toBe("22-Dec-2026");
    expect(nseDate("2027-01-05")).toBe("05-Jan-2027");
  });

  it("keeps one expiry and maps the published fields", () => {
    const body = { records: { timestamp: "18-Dec-2026 11:00:05", underlyingValue: 26010.5, data: [
      { strikePrice: 26000, expiryDate: "22-Dec-2026",
        CE: { lastPrice: 120, change: 20, impliedVolatility: 11.5, openInterest: 5000, changeinOpenInterest: 700, totalTradedVolume: 90000, buyPrice1: 119.5, sellPrice1: 120.5 },
        PE: { lastPrice: 95, change: -5, impliedVolatility: 12.5, openInterest: 8000, changeinOpenInterest: -300, totalTradedVolume: 70000, buyPrice1: 94.5, sellPrice1: 95.5 } },
      { strikePrice: 26000, expiryDate: "29-Dec-2026", CE: { lastPrice: 300 } },
      { strikePrice: 25900, expiryDate: "22-Dec-2026", PE: { lastPrice: 60, openInterest: 100 } },
    ] } };
    const ch = parseNseChain(body, "NIFTY", EXPIRY);
    expect(ch.rows.map((r) => r.strike)).toEqual([25900, 26000]);
    expect(ch.spot).toBe(26010.5);
    expect(ch.ts).toBe(at("2026-12-18", "11:00"));
    expect(ch.source).toBe("nse");
    const row = ch.rows[1]!;
    expect(row.ce).toMatchObject({ ltp: 120, iv: 11.5, oi: 5000, prev_oi: 4300, volume: 90000, prev_close: 100, bid: 119.5, ask: 120.5 });
    expect(row.pe).toMatchObject({ ltp: 95, oi: 8000, prev_oi: 8300, prev_close: 100 });
    expect(ch.rows[0]!.ce).toBeNull();
    expect(ch.estimated).toBeUndefined();
  });

  it("returns an empty chain for an answer it cannot read", () => {
    expect(parseNseChain({ unexpected: true }, "NIFTY", EXPIRY).rows).toEqual([]);
  });
});

describe("option chain on the free feed", () => {
  it("lists only upcoming expiries from the exchange contract list", async () => {
    expect(await provider(null).expiries("NIFTY")).toEqual([EXPIRY, "2026-12-29"]);
  });

  it("uses the market chain when NSE answers, and derives the Greeks from the published IV", async () => {
    const market: fno.OptionChain = { underlying: "NIFTY", expiry: EXPIRY, spot: SPOT, ts: NOW, source: "nse", rows: [
      { strike: 26000, ce: { ltp: 130, iv: 12, oi: 5000, prev_oi: 4000, volume: 10, prev_close: 100, delta: 0, gamma: 0, theta: 0, vega: 0, bid: 129, ask: 131, security_id: "" }, pe: null },
    ] };
    const ch = await provider(nseStub(async () => market), NOW + 1).optionChain("NIFTY", EXPIRY);
    expect(ch.estimated).toBeUndefined();
    expect(ch.source).toBe("nse");
    const ce = ch.rows[0]!.ce!;
    expect(ce.ltp).toBe(130);
    expect(ce.oi).toBe(5000);
    const want = fno.greeks(SPOT, 26000, yearsToExpiry(EXPIRY, NOW + 1), 0.065, 0.12, "CE");
    expect(ce.delta).toBeCloseTo(want.delta, 10);
    expect(ce.delta).toBeGreaterThan(0.45);
    expect(ce.delta).toBeLessThan(0.65);
  });

  it("falls back to an estimated chain, clearly marked, when NSE does not answer", async () => {
    const ch = await provider(nseStub(async () => { throw new DataError("NSE option_chain: HTTP 403"); }), NOW + 2).optionChain("NIFTY", EXPIRY);
    expect(ch.estimated).toEqual({ vol_pct: VIX, vol_source: "India VIX", reason: "the NSE website did not answer" });
    expect(ch.source).toBeUndefined();
    expect(ch.rows.map((r) => r.strike)).toEqual([25900, 26000, 26100]);
    const t = yearsToExpiry(EXPIRY, NOW + 2);
    for (const row of ch.rows) {
      // Each premium is the Black-Scholes price at India VIX, rounded to the 0.05 tick.
      expect(row.ce!.ltp).toBeCloseTo(fno.bsPrice(SPOT, row.strike, t, 0.065, 0.12, "CE"), 1);
      expect(row.pe!.ltp).toBeCloseTo(fno.bsPrice(SPOT, row.strike, t, 0.065, 0.12, "PE"), 1);
      // Put-call parity holds to within rounding.
      expect(Math.abs(row.ce!.ltp - row.pe!.ltp - (SPOT - row.strike * Math.exp(-0.065 * t)))).toBeLessThan(0.06);
      expect(row.ce!.oi).toBe(0);
      expect(row.ce!.iv).toBe(VIX);
    }
    expect(ch.rows[0]!.ce!.security_id).toBe("10");
  });

  it("prices an option contract from the same chain", async () => {
    const p = provider(null, NOW + 3);
    const ch = await p.optionChain("NIFTY", EXPIRY);
    const q = await p.quote([`NIFTY ${EXPIRY} 26100 PE`, `NIFTY ${EXPIRY} 99999 CE`]);
    expect(q[`NIFTY ${EXPIRY} 26100 PE`]!.ltp).toBe(ch.rows[2]!.pe!.ltp);
    expect(q[`NIFTY ${EXPIRY} 99999 CE`]).toBeUndefined();
  });

  it("says so when no contract expires on the chosen date", async () => {
    await expect(provider(null, NOW + 4).optionChain("NIFTY", "2026-12-23")).rejects.toThrow("No NIFTY option contracts expire on 2026-12-23");
  });

  it("measures realised volatility from daily closes", () => {
    // Closes alternating +1% and -1% in log terms: every return is 0.01 from a mean of 0, so the sample deviation is 0.01 * sqrt(20 / 19).
    const closes = [100];
    for (let i = 0; i < 20; i++) closes.push(closes[i]! * Math.exp(i % 2 ? -0.01 : 0.01));
    expect(realisedVol(closes)).toBeCloseTo(0.01 * Math.sqrt(20 / 19) * Math.sqrt(252), 10);
    expect(realisedVol([100, 101, 102])).toBeNull();
  });
});

describe("option screens on an estimated chain", () => {
  const ctx = (nse: NSE | null, now: number): svc.Ctx => {
    const store = new MemoryStore();
    return { cfg: { ...DEFAULTS }, now, data: provider(nse, now), nse: new NSE("test"), store, demo: false, source: svc.SOURCES.yahoo,
             dhanEnv: { clientId: "", pin: "", manualToken: "" }, dhanSessions: store };
  };

  it("labels the chain as estimated and shows no open-interest figures", async () => {
    const res = await svc.chain(ctx(null, NOW + 5), "NIFTY", null, 5);
    expect(res.source.timing).toBe("estimated");
    expect(res.source.note).toContain("NOT market quotes");
    expect(res.pcr.oi).toBeNull();
    expect(res.max_pain).toBeNull();
    expect(res.walls.resistance).toEqual([]);
    expect(res.lot_size).toBe(65);
    expect(res.atm).toBe(26000);
    expect(res.atm_iv).toBe(VIX);
  });

  it("builds a strategy from it and carries the label", async () => {
    const res = await svc.strategy(ctx(null, NOW + 6), { name: "bull-call-spread", underlying: "NIFTY", width: 1 });
    expect(res.source.timing).toBe("estimated");
    expect(res.legs.map((l: any) => [l.side, l.strike, l.kind])).toEqual([[1, 26000, "CE"], [-1, 26100, "CE"]]);
    // A 100-point call spread can never make more than 100 points a share less the debit, nor lose more than the debit.
    expect(res.analysis.max_profit + res.analysis.max_loss * -1).toBeCloseTo(100 * 65, 6);
  });

  it("labels a market chain as delayed NSE data and keeps its open interest", async () => {
    const q = (ltp: number, oi: number): fno.OptionQuote => ({ ltp, iv: 12, oi, prev_oi: oi - 10, volume: 5, prev_close: ltp, delta: 0, gamma: 0, theta: 0, vega: 0, bid: ltp, ask: ltp, security_id: "" });
    const market: fno.OptionChain = { underlying: "NIFTY", expiry: EXPIRY, spot: SPOT, ts: NOW, source: "nse",
      rows: [{ strike: 25900, ce: q(200, 100), pe: q(60, 400) }, { strike: 26000, ce: q(130, 300), pe: q(100, 300) }, { strike: 26100, ce: q(80, 500), pe: q(160, 100) }] };
    const res = await svc.chain(ctx(nseStub(async () => market), NOW + 7), "NIFTY", null, 5);
    expect(res.source).toMatchObject({ id: "nse", timing: "delayed" });
    expect(res.estimated).toBeUndefined();
    expect(res.pcr.oi).toBeCloseTo(800 / 900, 3);
    expect(res.max_pain).toBe(26000);
  });
});
