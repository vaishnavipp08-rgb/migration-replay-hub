/* eslint-disable @typescript-eslint/no-explicit-any */
// Indian transaction charges: brokerage, STT, exchange fees, SEBI fee, stamp duty and GST.
// Rates change with budgets and exchange circulars; verify against your broker's contract note.
import { UserError, rnd, type J } from "./util";

export const RATES: J = {
  effective: "2026-04-01",
  stt: { eq_intraday_sell: 0.00025, eq_delivery: 0.001, fut_sell: 0.0005, opt_sell: 0.0015, opt_exercise: 0.0015 },
  exchange: {
    NSE: { eq: 0.0000297, fut: 0.0000173, opt: 0.0003503 },
    BSE: { eq: 0.0000375, fut: 0.0, opt: 0.000325 },
  },
  sebi_per_crore: 10.0,
  stamp_buy: { eq_intraday: 0.00003, eq_delivery: 0.00015, fut: 0.00002, opt: 0.00003 },
  gst: 0.18,
};

export const SEGMENTS = ["eq_intraday", "eq_delivery", "fut", "opt"];

export function rates(override?: J): J {
  const out: J = structuredClone(RATES);
  for (const [key, value] of Object.entries(override ?? {})) {
    if (value && typeof value === "object" && !Array.isArray(value)) out[key] = { ...(out[key] ?? {}), ...value };
    else out[key] = value;
  }
  return out;
}

/** Charges for a round trip. Values are turnover in INR (premium turnover for options). */
export function compute(segment: string, buy: number, sell: number, exchange = "NSE", orders = 2,
                        brokerage?: J, override?: J): Record<string, number> {
  if (!SEGMENTS.includes(segment)) throw new UserError(`segment must be one of ${SEGMENTS.join(", ")}`);
  const r = rates(override);
  if (!r.exchange[exchange]) throw new UserError("exchange must be NSE or BSE");
  const b = brokerage ?? { per_order: 20.0, equity_pct_cap: 0.0003 };
  const perOrder = Number(b.per_order ?? 20);
  let brok: number;
  if (segment === "eq_delivery") brok = 0;
  else if (segment === "eq_intraday") {
    const cap = Number(b.equity_pct_cap ?? 0.0003);
    brok = Math.min(perOrder, buy * cap) + Math.min(perOrder, sell * cap);
  } else brok = perOrder * orders;
  const stt = segment === "eq_intraday" ? sell * r.stt.eq_intraday_sell
    : segment === "eq_delivery" ? (buy + sell) * r.stt.eq_delivery
    : segment === "fut" ? sell * r.stt.fut_sell : sell * r.stt.opt_sell;
  const kind = segment.startsWith("eq") ? "eq" : segment;
  const exch = (buy + sell) * r.exchange[exchange][kind];
  const sebi = ((buy + sell) * r.sebi_per_crore) / 1e7;
  const stamp = buy * r.stamp_buy[segment];
  const gst = (brok + exch + sebi) * r.gst;
  const total = brok + stt + exch + sebi + stamp + gst;
  return { brokerage: rnd(brok), stt: rnd(stt), exchange_txn: rnd(exch), sebi: rnd(sebi), stamp: rnd(stamp), gst: rnd(gst), total: rnd(total) };
}

export function segmentFor(kind: string, product = "MIS"): string {
  if (kind === "option") return "opt";
  if (kind === "future") return "fut";
  return product === "CNC" ? "eq_delivery" : "eq_intraday";
}
