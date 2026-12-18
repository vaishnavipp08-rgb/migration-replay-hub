/* eslint-disable @typescript-eslint/no-explicit-any */
// Small helpers shared by the engine: IST time, rounding and Python-style number formatting.

export type J = any;

/** Raised for problems the user can fix; the API returns these as HTTP 400 with the message. */
export class UserError extends Error {}
export class DataError extends UserError {}
export class TicketError extends UserError {}

export const IST_OFFSET_MS = 19_800_000;
const p2 = (n: number) => String(n).padStart(2, "0");

function shifted(ms: number): Date {
  return new Date(ms + IST_OFFSET_MS);
}

/** YYYY-MM-DD of a moment, in IST. */
export function dateOf(ms: number): string {
  const d = shifted(ms);
  return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())}`;
}

/** HH:MM of a moment, in IST. */
export function hhmm(ms: number): string {
  const d = shifted(ms);
  return `${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}`;
}

export function minutesOfDay(ms: number): number {
  const d = shifted(ms);
  return d.getUTCHours() * 60 + d.getUTCMinutes();
}

export function parseHhmm(text: string): number {
  const [h, m] = text.split(":");
  return Number(h) * 60 + Number(m);
}

/** ISO timestamp with the IST offset, e.g. 2026-10-29T09:45:00+05:30. */
export function iso(ms: number): string {
  const d = shifted(ms);
  return `${dateOf(ms)}T${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())}+05:30`;
}

/** Parses an ISO timestamp; a timestamp without a zone is read as IST. */
export function parseIso(text: string): number {
  let s = String(text).trim().replace(" ", "T");
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) s += "T00:00:00";
  if (/T\d{2}:\d{2}$/.test(s)) s += ":00";
  if (!/([zZ]|[+-]\d{2}:?\d{2})$/.test(s)) s += "+05:30";
  const ms = Date.parse(s);
  if (Number.isNaN(ms)) throw new UserError(`invalid timestamp ${text}`);
  return ms;
}

/** The moment `day` (YYYY-MM-DD) at HH:MM IST. */
export function at(day: string, time: string): number {
  return Date.parse(`${day}T${time}:00+05:30`);
}

export function addDays(day: string, n: number): string {
  return dateOf(at(day, "12:00") + n * 86_400_000);
}

/** Monday = 0 ... Sunday = 6. */
export function weekday(day: string): number {
  return (shifted(at(day, "12:00")).getUTCDay() + 6) % 7;
}

export const MIN = 60_000;

export function rnd(x: number, dp = 2): number {
  const k = 10 ** dp;
  const v = Math.round((x + Number.EPSILON * Math.sign(x)) * k) / k;
  return v === 0 ? 0 : v;
}

/** Python's `{x:g}`: up to six significant digits, no trailing zeros. */
export function g(x: number | null | undefined): string {
  if (x == null) return "None";
  return String(Number(x.toPrecision(6)));
}

/** Python's `{x:,.0f}`. */
export function comma0(x: number): string {
  return Math.round(x).toLocaleString("en-US");
}

export function f(x: number, dp = 2): string {
  return x.toFixed(dp);
}

export function signed(x: number, dp = 2): string {
  return `${x >= 0 ? "+" : ""}${x.toFixed(dp)}`;
}

export function sum(xs: number[]): number {
  let t = 0;
  for (const x of xs) t += x;
  return t;
}

export function mean(xs: number[]): number {
  return xs.length ? sum(xs) / xs.length : NaN;
}

/** numpy-style percentile (linear interpolation) on an ascending-sorted array. */
export function percentileSorted(sorted: ArrayLike<number>, q: number): number {
  const n = sorted.length;
  if (!n) return NaN;
  const pos = (q / 100) * (n - 1);
  const lo = Math.floor(pos);
  const hi = Math.min(n - 1, lo + 1);
  const a = sorted[lo] as number;
  const b = sorted[hi] as number;
  return a + (b - a) * (pos - lo);
}

/** Replaces NaN / Infinity with null so the result is valid JSON. */
export function jsonable(o: J): J {
  if (Array.isArray(o)) return o.map(jsonable);
  if (o && typeof o === "object") {
    const out: J = {};
    for (const [k, v] of Object.entries(o)) if (v !== undefined) out[k] = jsonable(v);
    return out;
  }
  if (typeof o === "number" && !Number.isFinite(o)) return null;
  return o;
}

export async function sha256Hex(text: string): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0")).join("");
}

export function stableStringify(o: J): string {
  if (Array.isArray(o)) return `[${o.map(stableStringify).join(",")}]`;
  if (o && typeof o === "object") {
    return `{${Object.keys(o).sort().filter((k) => o[k] !== undefined).map((k) => `${JSON.stringify(k)}:${stableStringify(o[k])}`).join(",")}}`;
  }
  return JSON.stringify(o ?? null);
}
