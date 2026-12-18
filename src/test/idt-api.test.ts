/* eslint-disable @typescript-eslint/no-explicit-any */
// The HTTP layer over the trading rules, driven the way the screens drive it (demo session, in-memory workspace).
import { readFile } from "node:fs/promises";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { FixtureData } from "@/lib/idt/data/fixture";
import { NSE } from "@/lib/idt/data/nse";
import { MemoryStore } from "@/lib/idt/engine/memoryStore";
import * as svc from "@/lib/idt/engine/service";
import { DataError } from "@/lib/idt/engine/util";
import { DEMO_NOW, dispatch, handleApi } from "@/lib/idt/server/http.server";

const ROOT = path.resolve(process.cwd(), "tests/fixtures/data");
const load = async (rel: string) => {
  try {
    return await readFile(path.join(ROOT, rel), "utf8");
  } catch {
    throw new DataError(`demo data missing: ${rel}`);
  }
};

async function client() {
  const store = new MemoryStore();
  await store.saveState("config", { max_loss_per_trade: 3000 });
  return async (method: string, p: string, body?: unknown) => {
    const ctx: svc.Ctx = { cfg: await svc.loadConfig(store, true), now: DEMO_NOW, data: new FixtureData(load),
      nse: new NSE("test", (f) => load(`nse/${f}`)), store, demo: true, dhanEnv: { clientId: "", pin: "", manualToken: "" }, dhanSessions: store };
    const url = new URL(`http://test/api${p}`);
    const res = await dispatch(ctx, new Request(url, { method, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) }), url, url.pathname.replace(/^\/api/, ""));
    return { status: res.status, body: (await res.json()) as any };
  };
}

describe("api", () => {
  it("answers health without sign-in and refuses everything else", async () => {
    const health = await handleApi(new Request("http://test/api/health"));
    expect(((await health.json()) as any).ok).toBe(true);
    expect((await handleApi(new Request("http://test/api/status"))).status).toBe(401);
    expect((await handleApi(new Request("http://test/api/status", { headers: { Authorization: "Bearer wrong" } }))).status).toBe(401);
    expect((await handleApi(new Request("http://test/api/journal?token=a.b.c"))).status).toBe(401);
  });

  it("serves markets, the chain and strategy templates", async () => {
    const call = await client();
    expect((await call("GET", "/indices")).body.indices.NIFTY.orb.state).toBe("triggered");
    const idx = (await call("GET", "/index/NIFTY?days=1")).body;
    expect(idx.candles[0].o).toBe(25940.0);
    const chain = (await call("GET", "/chain/NIFTY")).body;
    expect([chain.max_pain, chain.lot_size]).toEqual([26000, 65]);
    expect((await call("GET", "/strategies")).body["iron-condor"]).toBeTruthy();
    expect((await call("GET", "/nope")).status).toBe(404);
  });

  it("runs the trade flow and only confirms on a typed yes", async () => {
    const call = await client();
    expect((await call("POST", "/entry/NIFTY", {})).body.state).toBe("triggered");
    await call("POST", "/strategy", { name: "bull-call-spread", width: 4, write: true });
    expect((await call("POST", "/plan", { kind: "strategy", stop: "maxloss-pct:50", target: "1.5R" })).body.rr).toBe(1.5);
    expect((await call("POST", "/timemachine", { paths: 1000 })).body.monte_carlo.paths).toBe(1000);
    const orders = (await call("POST", "/size", {})).body;
    expect((await call("POST", "/risk")).body.verdict).toBe("PASS");
    expect((await call("GET", "/ticket")).body.order_hash).toBe(orders.hash);
    const refused = await call("POST", "/ticket/confirm", { hash: orders.hash, typed: "ok" });
    expect(refused.status).toBe(400);
    expect(refused.body.error).toContain("yes");
    expect((await call("POST", "/ticket/confirm", { hash: orders.hash, typed: "yes" })).body.confirmed).toBe(orders.hash);
    expect((await call("GET", "/status")).body.trades_today).toBe(1);
    expect((await call("POST", "/alerts", { from_plan: true })).body.length).toBe(3);
    expect((await call("POST", "/journal/close", { pnl: -500 })).body.pop().pnl).toBe(-500);
  });

  it("returns user mistakes as 400 with a message", async () => {
    const call = await client();
    const r = await call("POST", "/risk");
    expect([r.status, r.body.error]).toEqual([400, "No plan yet. Save a plan in the Trade screen first."]);
    expect((await call("PATCH", "/config", { data_provider: "x" })).status).toBe(400);
    expect((await call("PATCH", "/config", { allow_naked: true })).body.config.allow_naked).toBe(true);
  });
});
