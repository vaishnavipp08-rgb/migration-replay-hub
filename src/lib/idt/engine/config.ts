/* eslint-disable @typescript-eslint/no-explicit-any */
// Default settings. The owner's saved changes are merged over these.
import type { J } from "./util";

export const DEFAULTS: J = {
  mode: "paper", // always paper: the app never places orders
  data_provider: "dhan", // dhan | yahoo | fixture (set per request from data_source and what is connected)
  data_source: "auto", // auto (broker when connected, else the free delayed feed) | demo (recorded practice session)
  halt: false, // emergency stop: blocks every new paper entry
  max_open_positions: 3,
  capital: 100000,
  max_loss_per_trade: 1000,
  daily_loss_cap: 3000,
  max_trades_per_day: 5,
  leverage_cap: 5,
  or_minutes: 15,
  entry_expiry: "11:30",
  no_entries_before: "09:30",
  min_reward_risk: 1.0,
  min_volume_x: null,
  scan_min_price: 50.0,
  scan_min_turnover_cr: 25.0,
  entry_cutoff: "15:00",
  squareoff: "15:15",
  allow_short: false,
  allow_naked: false,
  block_expiry_day_selling: true,
  min_premium: 5.0,
  stale_quote_seconds: 60,
  require_ban_check: true,
  risk_free_rate: 0.065,
  product_intraday: "MIS",
  product_carry: "NRML",
  brokerage: { per_order: 20.0, equity_pct_cap: 0.0003 },
  charges_override: {},
  index_ids: {},
  holidays: [],
  nse_user_agent:
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0 Safari/537.36",
};

export const DEFAULT_WATCHLIST = ["RELIANCE", "HDFCBANK", "ICICIBANK", "INFY", "TCS", "SBIN"];

function isDict(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

export function mergeConfig(base: J, extra: J): J {
  const out: J = structuredClone(base);
  for (const [key, value] of Object.entries(extra ?? {})) {
    out[key] = isDict(value) && isDict(out[key]) ? mergeConfig(out[key], value) : value;
  }
  return out;
}
