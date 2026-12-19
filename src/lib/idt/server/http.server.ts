/* eslint-disable @typescript-eslint/no-explicit-any */
// The app's HTTP API: the same /api paths the original self-hosted server exposed.
// Every call except /api/health needs the signed-in owner's session token.
import { createClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import { currentCredentials, type DhanEnv } from "../data/dhanAuth";
import { DhanData } from "../data/dhan";
import { FixtureData } from "../data/fixture";
import { Instruments } from "../data/instruments";
import { NSE } from "../data/nse";
import { YahooData } from "../data/yahoo";
import { indexInfo } from "../engine/market";
import { MemoryStore } from "../engine/memoryStore";
import * as svc from "../engine/service";
import { STRATEGIES } from "../engine/strategy";
import { DataError, UserError, addDays, at, iso, jsonable, type J } from "../engine/util";
import { isAbortError } from "@/lib/error-capture";
import { liveInstrumentLoader } from "./instruments.server";
import { CloudStore, DhanSessions, demoLoader, localDemoLoader, type Db } from "./store.server";

export const VERSION = "1.0.0";
/** Demo mode replays a recorded session with the market clock pinned to this moment. */
export const DEMO_NOW = at("2026-10-29", "09:45");

class HttpError extends Error {
  constructor(public status: number, message: string) {
    super(message);
  }
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(jsonable(body)), {
  status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
});

function dhanEnv(): DhanEnv {
  return { clientId: process.env["DHAN_CLIENT_ID"] ?? "", pin: process.env["DHAN_PIN"] ?? "",
           manualToken: process.env["DHAN_ACCESS_TOKEN"] ?? "" };
}

async function authenticate(request: Request, url: URL): Promise<{ db: Db; userId: string }> {
  const header = request.headers.get("authorization") ?? "";
  const token = (header.startsWith("Bearer ") ? header.slice(7).trim() : "") || url.searchParams.get("token") || "";
  const supabaseUrl = process.env["SUPABASE_URL"];
  const key = process.env["SUPABASE_PUBLISHABLE_KEY"];
  if (!supabaseUrl || !key) throw new Error("backend is not configured");
  if (token.split(".").length !== 3) throw new HttpError(401, "invalid or missing token");
  const db = createClient<Database>(supabaseUrl, key, {
    global: { headers: { Authorization: `Bearer ${token}` } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data, error } = await db.auth.getClaims(token);
  const userId = data?.claims?.sub;
  if (error || !userId) throw new HttpError(401, "invalid or missing token");

  // This is a private, single-owner app: the first account to sign in owns it, everyone else is turned away.
  const owner = await db.from("idt_owner").select("user_id").maybeSingle();
  if (owner.error) throw new Error(`owner check failed: ${owner.error.message}`);
  if (!owner.data) {
    const claim = await db.from("idt_owner").insert({ user_id: userId });
    if (claim.error) throw new HttpError(403, "This app is private. It already belongs to another account.");
  }
  return { db, userId };
}

const localStore = new MemoryStore();

async function buildContext(
  store: svc.Store,
  sessions: { load(): Promise<any>; save(s: any): Promise<void> },
  loadDemo: (rel: string) => Promise<string>,
  loadInstruments: (key: string) => Promise<unknown[]>,
): Promise<svc.Ctx> {
  const env = dhanEnv();
  const cfg = await svc.loadConfig(store, false);
  // Prices: the recorded practice session when the owner picked it, else Dhan when it is set up, else the free delayed feed.
  const source = svc.SOURCES[cfg.data_source === "demo" ? "demo" : env.clientId ? "dhan" : "yahoo"];
  cfg.data_provider = source.id === "demo" ? "fixture" : source.id;
  if (source.id === "demo") {
    return {
      cfg,
      now: DEMO_NOW,
      data: new FixtureData(loadDemo, cfg.index_ids ?? {}),
      nse: new NSE(cfg.nse_user_agent, (f) => loadDemo(`nse/${f}`)),
      store,
      demo: true,
      source,
      dhanEnv: env,
      dhanSessions: sessions,
    };
  }
  const now = Date.now();
  if (source.id === "yahoo") {
    const nse = new NSE(cfg.nse_user_agent);
    const data = new YahooData(
      new Instruments(loadInstruments, cfg.index_ids ?? {}),
      undefined,
      undefined,
      { nse, riskFree: Number(cfg.risk_free_rate) },
    );
    return {
      cfg,
      now,
      data,
      nse,
      store,
      demo: false,
      source,
      dhanEnv: env,
      dhanSessions: sessions,
    };
  }
  const credentials = async (): Promise<[string, string]> => {
    const creds = currentCredentials(env, await sessions.load(), Date.now());
    if (!creds) throw new DataError("Dhan is not connected. Enter today's TOTP in Settings.");
    return creds;
  };
  const data = new DhanData(
    new Instruments(loadInstruments, cfg.index_ids ?? {}),
    credentials,
  );
  return {
    cfg,
    now,
    data,
    nse: new NSE(cfg.nse_user_agent),
    store,
    demo: false,
    source,
    dhanEnv: env,
    dhanSessions: sessions,
  };
}

async function context(db: Db, userId: string): Promise<svc.Ctx> {
  return buildContext(
    new CloudStore(db, userId),
    new DhanSessions(userId),
    demoLoader(db),
    liveInstrumentLoader(db),
  );
}

async function localContext(): Promise<svc.Ctx> {
  return buildContext(
    localStore,
    localStore,
    localDemoLoader(),
    liveInstrumentLoader(null),
  );
}

// --- input helpers ---------------------------------------------------------------------

function number(v: unknown, name: string, fallback: number | null): number | null {
  if (v === undefined || v === null || v === "") return fallback;
  const n = Number(v);
  if (!Number.isFinite(n)) throw new UserError(`${name} must be a number`);
  return n;
}
const int = (v: unknown, name: string, fallback: number, lo: number, hi: number) =>
  Math.min(hi, Math.max(lo, Math.trunc(number(v, name, fallback) as number)));
function text(v: unknown, name: string, fallback: string | null, max = 80): string | null {
  if (v === undefined || v === null || v === "") return fallback;
  if (typeof v !== "string" || v.length > max) throw new UserError(`${name} is not valid`);
  return v;
}
const flag = (v: unknown, fallback: boolean) => (v === undefined || v === null ? fallback : v === true || v === "true" || v === "1");
function symbol(v: string): string {
  const s = decodeURIComponent(v).trim();
  if (!/^[A-Za-z0-9 :&._-]{1,60}$/.test(s)) throw new UserError("that symbol is not valid");
  return s;
}

type Handler = (ctx: svc.Ctx, m: string[], q: URLSearchParams, body: J) => Promise<unknown> | unknown;

const ROUTES: [method: string, pattern: RegExp, handler: Handler][] = [
  ["GET", /^\/status$/, (c) => svc.status(c)],
  ["GET", /^\/config$/, (c) => svc.getConfig(c.cfg)],
  ["PATCH", /^\/config$/, (c, _m, _q, b) => svc.updateConfig(c, b)],
  ["GET", /^\/dhan$/, (c) => svc.dhanStatus(c)],
  ["POST", /^\/dhan\/login$/, (c, _m, _q, b) => svc.dhanLogin(c, String(b.totp ?? ""))],
  ["DELETE", /^\/dhan$/, (c) => svc.dhanLogout(c)],
  ["GET", /^\/indices$/, (c) => svc.indexBoard(c)],
  ["GET", /^\/index\/([^/]+)$/, (c, m, q) => svc.indexView(c, symbol(m[1]!), int(q.get("interval"), "interval", 5, 1, 60),
    int(q.get("days"), "days", 2, 1, 30), flag(q.get("future"), false), true)],
  ["GET", /^\/expiries\/([^/]+)$/, (c, m) => svc.expiries(c, symbol(m[1]!))],
  ["GET", /^\/chain\/([^/]+)$/, (c, m, q) => svc.chain(c, symbol(m[1]!), text(q.get("expiry"), "expiry", null),
    int(q.get("strikes"), "strikes", 10, 1, 60))],
  ["GET", /^\/diagnostics\/chain\/([^/]+)$/, async (c, m) => {
    const und = symbol(m[1]!).toUpperCase();
    const exp = await svc.pickExpiry(c.data, und, null, iso(c.now).slice(0, 10));
    try {
      const body = await c.nse.optionChainRaw(und, exp, !!indexInfo(und));
      const rows: J[] = body?.records?.data ?? body?.filtered?.data ?? [];
      return { expiry: exp, keys: Object.keys(body ?? {}), record_keys: Object.keys(body?.records ?? {}), rows: rows.length,
               sample: rows[Math.floor(rows.length / 2)] ?? null, spot: body?.records?.underlyingValue ?? null, timestamp: body?.records?.timestamp ?? null };
    } catch (e) {
      if (!(e instanceof DataError)) throw e;
      return { expiry: exp, error: e.message };
    }
  }],
  ["GET", /^\/strategies$/, () => STRATEGIES],
  ["POST", /^\/strategy$/, (c, _m, _q, b) => {
    if (b.legs !== undefined && !(Array.isArray(b.legs) && b.legs.length <= 12 && b.legs.every((l: unknown) => typeof l === "string" && l.length <= 24))) {
      throw new UserError("legs must be a short list like +1x26000CE");
    }
    return svc.strategy(c, {
      name: text(b.name, "name", null) ?? "", underlying: symbol(text(b.underlying, "underlying", "NIFTY")!),
      expiry: text(b.expiry, "expiry", null), lots: int(b.lots, "lots", 1, 1, 500), offset: int(b.offset, "offset", 0, -100, 100),
      width: int(b.width, "width", 2, 1, 100), delta: number(b.delta, "delta", null), legs: b.legs ?? [], write: flag(b.write, false), curve: true,
    });
  }],
  ["GET", /^\/scan\/([^/]+)$/, (c, m, q) => svc.scan(c, m[1]!, text(q.get("universe"), "universe", "watchlist", 2000)!,
    int(q.get("limit"), "limit", 20, 1, 200), 60)],
  ["POST", /^\/entry\/([^/]+)$/, (c, m, _q, b) => svc.entryCheck(c, symbol(m[1]!), text(b.setup, "setup", "orb")!,
    number(b.above, "above", null), number(b.below, "below", null), flag(b.write, true))],
  ["GET", /^\/plan$/, (c) => svc.getPlan(c.store)],
  ["POST", /^\/plan$/, (c, _m, _q, b) => svc.exitPlan(c, {
    kind: text(b.kind, "kind", null), stop: text(b.stop, "stop", null), target: text(b.target, "target", null),
    option: text(b.option, "option", "auto")!, strike_offset: int(b.strike_offset, "strike_offset", 0, -100, 100),
    expiry: text(b.expiry, "expiry", null), symbol: b.symbol ? symbol(String(b.symbol)) : null, side: text(b.side, "side", "long")!,
    entry: number(b.entry, "entry", null), write: flag(b.write, true),
  })],
  ["POST", /^\/timemachine$/, (c, _m, _q, b) => svc.timemachine(c, int(b.paths, "paths", 10000, 100, 50000),
    int(b.seed, "seed", 42, 0, 2 ** 31 - 1), int(b.days, "days", 59, 20, 59))],
  ["POST", /^\/size$/, (c, _m, _q, b) => svc.size(c, number(b.max_loss, "max_loss", null), flag(b.write, true))],
  ["GET", /^\/orders$/, async (c) => ({ orders: await c.store.loadState("orders"), risk: await c.store.loadState("risk") })],
  ["POST", /^\/risk$/, (c) => svc.risk(c)],
  ["GET", /^\/ticket$/, (c) => svc.ticketShow(c)],
  ["POST", /^\/ticket\/confirm$/, (c, _m, _q, b) => {
    if (String(b.typed ?? "").trim().toLowerCase() !== "yes") throw new UserError('type "yes" to confirm this order');
    return svc.ticketConfirm(c, String(b.hash ?? ""));
  }],
  ["GET", /^\/positions$/, (c) => svc.positions(c)],
  ["POST", /^\/positions\/close$/, (c, _m, _q, b) => svc.positionClose(c, text(b.id, "id", "", 64) ?? "")],
  ["POST", /^\/halt$/, (c, _m, _q, b) => {
    if (typeof b.on !== "boolean") throw new UserError("say whether the emergency stop is on or off");
    return svc.setHalt(c, b.on);
  }],
  ["GET", /^\/backtests$/, (c) => c.store.listRuns()],
  ["GET", /^\/backtests\/options$/, (c) => svc.backtestOptions(c)],
  ["GET", /^\/backtests\/presets$/, (c) => svc.backtestPresets(c.store)],
  ["POST", /^\/backtests\/presets$/, (c, _m, _q, b) => {
    if (!b.config || typeof b.config !== "object" || Array.isArray(b.config)) throw new UserError("nothing to save");
    return svc.backtestPresetSave(c.store, text(b.name, "name", "", 60) ?? "", b.config);
  }],
  ["DELETE", /^\/backtests\/presets$/, (c, _m, q) => svc.backtestPresetDelete(c.store, q.get("name") ?? "")],
  ["POST", /^\/backtests$/, (c, _m, _q, b) => svc.backtestRun(c, {
    symbol: symbol(text(b.symbol, "symbol", null) ?? ""), ...(b.kind ? { kind: text(b.kind, "kind", null)! } : {}),
    setup: text(b.setup, "setup", "orb")!, sides: text(b.sides, "sides", "both")!,
    stop_rule: text(b.stop_rule, "stop_rule", "or-mid")!, target_rule: text(b.target_rule, "target_rule", "1.5R")!,
    bar_minutes: int(b.bar_minutes, "bar_minutes", 5, 1, 60), from: text(b.from, "from", "")!, to: text(b.to, "to", "")!,
    capital: number(b.capital, "capital", null), max_loss_per_trade: number(b.max_loss_per_trade, "max_loss_per_trade", null),
    daily_loss_cap: number(b.daily_loss_cap, "daily_loss_cap", null), or_minutes: number(b.or_minutes, "or_minutes", null),
    entry_expiry: text(b.entry_expiry, "entry_expiry", null), squareoff: text(b.squareoff, "squareoff", null),
    lot_size: number(b.lot_size, "lot_size", null), costs: flag(b.costs, true), slippage_pct: number(b.slippage_pct, "slippage_pct", 0),
    name: text(b.name, "name", null, 160), save: flag(b.save, true),
  })],
  ["GET", /^\/backtests\/([0-9a-f-]{36}|run-\d+)$/, async (c, m) => {
    const run = await c.store.loadRun(m[1]!);
    if (!run) throw new HttpError(404, "that saved backtest no longer exists");
    return run;
  }],
  ["DELETE", /^\/backtests\/([0-9a-f-]{36}|run-\d+)$/, async (c, m) => {
    await c.store.deleteRun(m[1]!);
    return c.store.listRuns();
  }],
  ["GET", /^\/journal$/, (c, _m, q) => svc.journal(c, int(q.get("tail"), "tail", 50, 0, 1000))],
  ["POST", /^\/journal\/close$/, (c, _m, _q, b) => {
    const pnl = number(b.pnl, "pnl", null);
    if (pnl === null) throw new UserError("pnl is required");
    return svc.journalClose(c, pnl, b.symbol ? symbol(String(b.symbol)).toUpperCase() : null, text(b.note, "note", null, 500));
  }],
  ["GET", /^\/alerts$/, (c) => svc.alertsList(c.store)],
  ["POST", /^\/alerts$/, (c, _m, _q, b) => svc.alertsAdd(c, flag(b.from_plan, false), b.symbol ? symbol(String(b.symbol)) : null,
    number(b.above, "above", null), number(b.below, "below", null), text(b.label, "label", null, 120))],
  ["DELETE", /^\/alerts$/, (c) => svc.alertsClear(c.store)],
  ["POST", /^\/alerts\/check$/, (c) => svc.alertsCheck(c)],
  ["GET", /^\/news$/, (c, _m, q) => svc.news(c, text(q.get("symbols"), "symbols", null, 400), int(q.get("hours"), "hours", 24, 1, 720))],
  ["GET", /^\/ban$/, (c) => svc.ban(c)],
  ["GET", /^\/results\/([^/]+)$/, (c, m, q) => svc.results(c, symbol(m[1]!), int(q.get("quarters"), "quarters", 8, 1, 40))],
  ["GET", /^\/insider\/([^/]+)$/, (c, m, q) => svc.insider(c, m[1]!, q.get("symbol") ? symbol(q.get("symbol")!) : null,
    int(q.get("days"), "days", 30, 1, 365))],
  ["GET", /^\/charges$/, (c, _m, q) => {
    const buy = number(q.get("buy"), "buy", null);
    const sell = number(q.get("sell"), "sell", null);
    if (buy === null || sell === null || !q.get("segment")) throw new UserError("segment, buy and sell are required");
    return svc.charges(c.cfg, q.get("segment")!, buy, sell, q.get("exchange") ?? "NSE");
  }],
];

/** One check per connection; `retry` tells the browser when to reconnect, which keeps each request short. */
async function events(ctx: svc.Ctx, q: URLSearchParams): Promise<Response> {
  const interval = Math.max(number(q.get("interval"), "interval", 15) as number, 5);
  let out = `retry: ${Math.round(interval * 1000)}\n\n`;
  try {
    const res = await svc.alertsCheck(ctx);
    for (const a of res.fired) out += `event: alert\ndata: ${JSON.stringify(jsonable(a))}\n\n`;
    out += `event: tick\ndata: ${JSON.stringify({ as_of: res.as_of, pending: res.pending.length })}\n\n`;
  } catch (e) {
    if (!(e instanceof UserError)) throw e;
    out += `event: error\ndata: ${JSON.stringify({ error: e.message })}\n\n`;
  }
  return new Response(out, { headers: { "content-type": "text/event-stream", "cache-control": "no-cache" } });
}

function hasSupabaseBackend(): boolean {
  return Boolean(process.env["SUPABASE_URL"] && process.env["SUPABASE_PUBLISHABLE_KEY"]);
}

export async function handleApi(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api/, "").replace(/\/+$/, "") || "/";
  try {
    if (path === "/health" && request.method === "GET") {
      // Open to anyone: it only says the server is up and, with ?probe=1, whether the public price feed answers.
      const body: J = { ok: true, version: VERSION, now: iso(Date.now()), broker_connected: !!dhanEnv().clientId, paper_only: true };
      if (url.searchParams.get("probe") === "1") {
        try {
          const feed = new YahooData(new Instruments(async () => []));
          const day = iso(Date.now()).slice(0, 10);
          const bars = await feed.candles("NIFTY", "D", addDays(day, -7), day);
          const last = bars[bars.length - 1];
          body.delayed_feed = last ? { ok: true, nifty: last.close, price_date: iso(last.t).slice(0, 10) } : { ok: false, error: "no bars" };
        } catch (e) {
          body.delayed_feed = { ok: false, error: e instanceof UserError ? e.message : "unexpected error" };
        }
      }
      return json(body);
    }
    if (!hasSupabaseBackend()) {
      return await dispatch(await localContext(), request, url, path);
    }
    const { db, userId } = await authenticate(request, url);
    return await dispatch(await context(db, userId), request, url, path);
  } catch (e) {
    return failure(e);
  }
}

/** Runs one authenticated API call against a prepared workspace. */
export async function dispatch(ctx: svc.Ctx, request: Request, url: URL, path: string): Promise<Response> {
  try {
    if (path === "/events" && request.method === "GET") return await events(ctx, url.searchParams);
    for (const [method, pattern, handler] of ROUTES) {
      const m = pattern.exec(path);
      if (!m || method !== request.method) continue;
      let body: J = {};
      if (method === "POST" || method === "PATCH") {
        const raw = await request.text();
        if (raw.length > 20_000) throw new UserError("request is too large");
        try {
          body = raw ? JSON.parse(raw) : {};
        } catch {
          throw new UserError("request body must be JSON");
        }
        if (!body || typeof body !== "object" || Array.isArray(body)) throw new UserError("request body must be a JSON object");
      }
      return json(await handler(ctx, m, url.searchParams, body));
    }
    return json({ error: "not found" }, 404);
  } catch (e) {
    return failure(e);
  }
}

function failure(e: unknown): Response {
  if (isAbortError(e)) return new Response(null, { status: 499 });
  if (e instanceof HttpError) return json({ error: e.message }, e.status);
  if (e instanceof UserError) return json({ error: e.message }, 400);
  if (e instanceof URIError) return json({ error: "that address is not valid" }, 400);
  console.error("[idt] api error", e);
  return json({ error: "Something went wrong on the server. Please try again." }, 500);
}
