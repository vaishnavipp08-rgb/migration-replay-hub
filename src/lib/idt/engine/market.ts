// Indian market clock, session phases and the index registry.
import { at, dateOf, minutesOfDay, weekday } from "./util";

export interface IndexInfo {
  name: string;
  security_id: number; // Dhan IDX_I security id
  exchange: "NSE" | "BSE";
  fno_segment: string | null;
  strike_step: number;
}

// Lot sizes and expiry days are deliberately absent: they are read from the instrument list and expiry list.
export const INDICES: Record<string, IndexInfo> = {
  NIFTY: { name: "NIFTY", security_id: 13, exchange: "NSE", fno_segment: "NSE_FNO", strike_step: 50 },
  BANKNIFTY: { name: "BANKNIFTY", security_id: 25, exchange: "NSE", fno_segment: "NSE_FNO", strike_step: 100 },
  FINNIFTY: { name: "FINNIFTY", security_id: 27, exchange: "NSE", fno_segment: "NSE_FNO", strike_step: 50 },
  MIDCPNIFTY: { name: "MIDCPNIFTY", security_id: 442, exchange: "NSE", fno_segment: "NSE_FNO", strike_step: 25 },
  SENSEX: { name: "SENSEX", security_id: 51, exchange: "BSE", fno_segment: "BSE_FNO", strike_step: 100 },
  BANKEX: { name: "BANKEX", security_id: 69, exchange: "BSE", fno_segment: "BSE_FNO", strike_step: 100 },
  INDIAVIX: { name: "INDIAVIX", security_id: 21, exchange: "NSE", fno_segment: null, strike_step: 1 },
};

const ALIASES: Record<string, string> = {
  NIFTY50: "NIFTY", "NIFTY 50": "NIFTY", NIFTYBANK: "BANKNIFTY", "BANK NIFTY": "BANKNIFTY",
  "INDIA VIX": "INDIAVIX", VIX: "INDIAVIX", MIDCAP: "MIDCPNIFTY",
};

export function indexInfo(name: string, overrides?: Record<string, number> | null): IndexInfo | null {
  const upper = name.toUpperCase();
  const key = ALIASES[upper] ?? upper;
  const info = INDICES[key];
  if (!info) return null;
  const id = overrides?.[key];
  return id != null ? { ...info, security_id: Number(id) } : info;
}

const PRE_OPEN = 9 * 60;
const OPEN = 9 * 60 + 15;
export const CLOSE = 15 * 60 + 30;

export function isTradingDay(day: string, holidays?: string[] | null): boolean {
  return weekday(day) < 5 && !(holidays ?? []).includes(day);
}

export function phase(ms: number, holidays?: string[] | null): string {
  if (!isTradingDay(dateOf(ms), holidays)) return "holiday";
  const t = minutesOfDay(ms);
  if (t < PRE_OPEN) return "before-open";
  if (t < OPEN) return "pre-open";
  if (t < CLOSE) return "open";
  return "closed";
}

/** Calendar time to the 15:30 IST expiry, in years (floored at one minute). */
export function yearsToExpiry(expiry: string, ms: number): number {
  const seconds = (at(expiry, "15:30") - ms) / 1000;
  return Math.max(seconds, 60) / (365 * 24 * 3600);
}
