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
import * as svc from "../engine/service";
import { STRATEGIES } from "../engine/strategy";
import { DataError, UserError, at, iso, jsonable, type J } from "../engine/util";
import { liveInstrumentLoader } from "./instruments.server";
import { CloudStore, DhanSessions, demoLoader, type Db } from "./store.server";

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

async function context(db: Db, userId: string): Promise<svc.Ctx> {
  const env = dhanEnv();
  const demo = !env.clientId;
  const store = new CloudStore(db, userId);
  const sessions = new DhanSessions(userId);
  const cfg = await svc.loadConfig(store, demo);
  if (demo) {
    const load = demoLoader(db);
    return { cfg, now: DEMO_NOW, data: new FixtureData(load, cfg.index_ids ?? {}), nse: new NSE(cfg.nse_user_agent, (f) => load(`nse/${f}`)),
             store, demo, dhanEnv: env, dhanSessions: sessions };
  }
  const now = Date.now();
  const credentials = async (): Promise<[string, string]> => {
    const creds = currentCredentials(env, await sessions.load(), Date.now());
    if (!creds) throw new DataError("Dhan is not connected. Enter today's TOTP in Settings.");
    return creds;
  };
  const data = new DhanData(new Instruments(liveInstrumentLoader(db), cfg.index_ids ?? {}), credentials);
  return { cfg, now, data, nse: new NSE(cfg.nse_user_agent), store, demo, dhanEnv: env, dhanSessions: sessions };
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

export async function handleApi(request: Request): Promise<Response> {
  const url = new URL(request.url);
  const path = url.pathname.replace(/^\/api/, "").replace(/\/+$/, "") || "/";
  try {
    if (path === "/health" && request.method === "GET") {
      const demo = !dhanEnv().clientId;
      return json({ ok: true, version: VERSION, demo, now: iso(demo ? DEMO_NOW : Date.now()) });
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
  if (e instanceof HttpError) return json({ error: e.message }, e.status);
  if (e instanceof UserError) return json({ error: e.message }, 400);
  if (e instanceof URIError) return json({ error: "that address is not valid" }, 400);
  console.error("[idt] api error", e);
  return json({ error: "Something went wrong on the server. Please try again." }, 500);
}
