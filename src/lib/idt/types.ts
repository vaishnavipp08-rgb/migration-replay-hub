// Response shapes from the idt API (subset the UI reads).

export interface Orb {
  state: "waiting" | "triggered" | "expired";
  side?: "long" | "short";
  trigger_time?: string;
  entry?: number;
  detail?: string;
}

export interface BoardEntry {
  last: number;
  change_pct: number | null;
  orb: Orb;
  ema: { ema9: number; ema21: number; trend: "up" | "down" | "mixed" };
  cpr_read: string | null;
  day: { open: number; high: number; low: number };
  error?: string;
}

export interface Source {
  id: "dhan" | "yahoo" | "demo";
  timing: "live" | "delayed" | "demo";
  label: string;
  note: string;
}

export interface Board {
  as_of: string;
  prices_as_of?: string | null;
  source?: Source;
  indices: Record<string, BoardEntry>;
}

export interface Candle { t: number; o: number; h: number; l: number; c: number; v: number }

export interface IndexView {
  symbol: string;
  as_of: string;
  source?: Source;
  last: number;
  change_pct: number | null;
  day: { open: number; high: number; low: number };
  opening_range: { high: number; low: number; mid: number; width: number } | null;
  orb: Orb;
  prev_day: { date: string; high: number; low: number; close: number } | null;
  cpr: Record<string, number>;
  cpr_read: string | null;
  ema: { ema9: number; ema21: number; trend: string };
  vwap: number | null;
  vwap_note?: string;
  candles: Candle[];
  series: { ema9: (number | null)[]; ema21: (number | null)[]; vwap: (number | null)[] };
}

export interface OptionSide {
  ltp: number;
  iv: number;
  oi: number;
  oi_change: number;
  volume: number;
  delta: number;
  buildup: string;
}

export interface ChainRow { strike: number; ce?: OptionSide; pe?: OptionSide }

/** Where a price came from and how fresh it is; `estimated` means a model value, not a market quote. */
export interface PriceSource { id: string; timing: string; label: string; note: string }

export interface Chain {
  underlying: string;
  expiry: string;
  spot: number;
  days_to_expiry: number;
  atm: number;
  atm_iv: number | null;
  atm_straddle: number;
  expected_move: { points: number; range: [number, number] };
  pcr: { oi: number | null; volume: number | null; oi_change: number | null; ce_oi: number; pe_oi: number };
  max_pain: number | null;
  max_pain_distance_pct: number | null;
  source?: PriceSource;
  estimated?: { vol_pct: number; vol_source: string; reason: string } | null;
  walls: {
    resistance: { strike: number; oi: number; oi_change: number }[];
    support: { strike: number; oi: number; oi_change: number }[];
  };
  skew: { put_3pct_iv: number | null; call_3pct_iv: number | null };
  bias: string;
  lot_size: number;
  table: ChainRow[];
}

export interface Leg {
  kind: "CE" | "PE" | "FUT";
  strike: number;
  side: 1 | -1;
  lots: number;
  premium: number;
  expiry: string;
  iv: number;
  symbol: string;
}

export interface StrategyResult {
  source?: PriceSource;
  estimated?: { vol_pct: number; vol_source: string; reason: string } | null;
  name: string;
  underlying: string;
  expiry: string;
  spot: number;
  lot_size: number;
  view: string;
  legs: Leg[];
  analysis: {
    net_premium: number;
    premium_type: "debit" | "credit";
    max_profit: number | null;
    max_loss: number | null;
    unlimited_profit: boolean;
    unlimited_loss: boolean;
    breakevens: number[];
    naked: string[];
  };
  greeks: { delta: number; gamma: number; theta: number; vega: number };
  margin: { total?: number; source?: string; error?: string };
  warning?: string;
  curve: { x: number[]; expiry: number[]; today: number[] };
}

export interface Plan {
  premium_source?: PriceSource;
  symbol: string;
  kind: "equity" | "future" | "option" | "strategy";
  side: string;
  setup: string;
  basis: "underlying" | "premium" | "pnl";
  contract: string | null;
  unit: string;
  lot_size: number;
  entry: number;
  stop?: number;
  target?: number;
  stop_pnl?: number;
  target_pnl?: number;
  underlying_entry: number;
  underlying_stop?: number;
  underlying_target?: number;
  risk_per_unit: number;
  reward_per_unit: number;
  rr: number;
  stop_rule: string;
  target_rule: string;
  squareoff: string;
  trigger_time?: string | null;
  strategy?: string;
}

export interface Orders {
  units: number;
  unit: string;
  lot_size: number;
  legs: { symbol: string; side: "BUY" | "SELL"; quantity: number; lots: number | null; price: number; product: string }[];
  loss_at_stop: number;
  profit_at_target: number;
  charges: { if_stopped: number; if_target: number };
  margin: { total: number; source?: string };
  notes: string[];
  hash: string;
  rr?: number;
  entry_now?: number | null;
  decided_by?: string;
}

export interface RiskVerdict {
  verdict: "PASS" | "BLOCK";
  reasons: string[];
  checks: { rule: string; ok: boolean; detail: string }[];
  order_hash: string;
  ts: string;
}

export interface Ticket {
  mode: string;
  order_hash: string;
  symbol: string;
  entries: { action: string; symbol: string; product: string; order_type: string; price: number; quantity: number; lots: number | null }[];
  exits: Record<string, string | number | null>[];
  oco: string;
  square_off: string;
  loss_at_stop: number;
  profit_at_target: number;
  margin: { total: number };
  charges: { if_stopped: number; if_target: number };
}

export interface TimeMachine {
  monte_carlo: {
    paths: number;
    p_target: number;
    p_stop: number;
    p_flat: number;
    p_green?: number;
    r_at_target?: number | null;
    seed?: number;
    pnl_per_unit: { mean: number; median: number; p5: number; p95: number };
    expected_r: number | null;
    sessions_sampled: number;
    from: string;
    to: string;
  };
  replay: { fired?: number; win_rate?: number | null; avg_r?: number | null; sessions?: number; skipped?: string;
            target?: number; stop?: number; flat?: number };
  verdict?: string;
  verdict_notes?: string[];
  replay_line?: string;
  sized?: { units: number; expected_pnl: number };
  caveat: string;
}

export interface Alert {
  id: string;
  kind: "price" | "pnl" | "time";
  symbol: string | null;
  op: string;
  value: number | string;
  label: string;
  fired: boolean;
  fired_at?: string;
  observed?: number | string;
}

export interface DhanStatus {
  connected: boolean;
  source: "env" | "totp" | null;
  client_id_set: boolean;
  pin_set: boolean;
  totp_login_available: boolean;
  client_name?: string | null;
  expires_at: string | null;
  expires_in_seconds: number | null;
  message: string;
}

export interface Status {
  now: string;
  phase: string;
  mode: string;
  data_provider: string;
  trades_today: number;
  realised_today: number;
  limits: Record<string, number | boolean>;
  demo?: boolean;
  source?: Source;
  halt?: boolean;
  open_positions?: number;
  dhan?: DhanStatus | null;
}

export interface JournalEntry {
  type: "confirm" | "close" | "note";
  reason?: string;
  gross?: number;
  charges?: number;
  ts: string;
  symbol?: string;
  pnl?: number;
  hash?: string;
  kind?: string;
  loss_at_stop?: number;
  note?: string;
  mode?: string;
}

export interface PaperPosition {
  id: string;
  opened: string;
  symbol: string;
  kind: string;
  side: string | null;
  units: number;
  legs: { symbol: string; side: "BUY" | "SELL"; quantity: number; price: number }[];
  stop: number | null;
  target: number | null;
  underlying_stop: number | null;
  underlying_target: number | null;
  stop_pnl: number | null;
  target_pnl: number | null;
  squareoff: string | null;
  loss_at_stop: number;
  unrealised: number | null;
  marks: Record<string, number | null>;
  underlying_price: number | null;
}

export interface PaperDesk {
  as_of: string;
  source: Source;
  halt: boolean;
  positions: PaperPosition[];
  closed_now: JournalEntry[];
  account: { capital: number; realised: number; unrealised: number | null; equity: number | null; realised_today: number;
             trades_today: number; closed_trades: number; wins: number };
  limits: { max_loss_per_trade: number; daily_loss_cap: number; max_trades_per_day: number; max_open_positions: number };
  note: string;
}

export interface BacktestConfig {
  symbol: string;
  kind: "equity" | "future";
  setup: string;
  sides: string;
  stop_rule: string;
  target_rule: string;
  bar_minutes: number;
  from: string;
  to: string;
  capital: number;
  max_loss_per_trade: number;
  daily_loss_cap: number;
  leverage_cap: number;
  or_minutes: number;
  entry_expiry: string;
  squareoff: string;
  lot_size: number;
  costs: boolean;
  slippage_pct: number;
}

export interface BacktestSummary {
  net_pnl: number; net_pct: number; final_equity: number; gross_pnl: number; charges: number; trades: number; wins: number; losses: number;
  win_rate: number | null; avg_win: number | null; avg_loss: number | null; profit_factor: number | null; expectancy: number | null;
  avg_r: number | null; max_drawdown: number; max_drawdown_pct: number; best: number | null; worst: number | null;
  targets: number; stops: number; squareoffs: number; sessions: number; no_trigger: number; other_side: number; skipped: number;
  buy_hold_pct: number;
}

export interface BacktestPeriod { asked_from: string; asked_to: string; first_session: string; last_session: string; sessions: number }

export interface BacktestTrade {
  day: string; side: string; entry_time: string; entry: number; stop: number; target: number; exit_time: string; exit: number;
  result: string; quantity: number; units: number; gross: number; charges: number; net: number; r: number; equity: number;
}

export interface BacktestResult {
  id?: string;
  name: string;
  created_at?: string;
  config: BacktestConfig;
  period: BacktestPeriod;
  summary: BacktestSummary;
  trades: BacktestTrade[];
  equity: { day: string; equity: number; drawdown: number }[];
  skipped: { day: string; reason: string }[];
  notes: string[];
  source: Source;
}

export interface BacktestSaved {
  id: string;
  name: string;
  created_at: string;
  config: BacktestConfig;
  summary: BacktestSummary & { period: BacktestPeriod; source: string };
}

export interface BacktestOptions {
  source: Source;
  setups: Record<string, { label: string; detail: string; stop_rules: string[] }>;
  bar_sizes: number[];
  history: Record<string, string>;
  today: string;
  instruments: string[];
  defaults: { capital: number; max_loss_per_trade: number; daily_loss_cap: number; leverage_cap: number; or_minutes: number;
              entry_expiry: string; squareoff: string; no_entries_before: string | null };
}
