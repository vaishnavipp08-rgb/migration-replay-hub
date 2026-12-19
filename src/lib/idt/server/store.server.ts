/* eslint-disable @typescript-eslint/no-explicit-any */
// The owner's workspace in Lovable Cloud: settings, setup, plan, order, alerts and the journal.
import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "@/integrations/supabase/types";
import type { DhanSession, SessionStore } from "../data/dhanAuth";
import type { Store } from "../engine/service";
import { DataError, type J } from "../engine/util";

export type Db = SupabaseClient<Database>;

function fail(what: string, error: { message: string }): never {
  console.error(`[idt] ${what}: ${error.message}`);
  throw new Error(`Could not ${what}`);
}

export class CloudStore implements Store {
  private journalCache: J[] | null = null;

  constructor(private db: Db, private userId: string) {}

  async loadState(name: string): Promise<J | null> {
    const { data, error } = await this.db.from("idt_state").select("data").eq("user_id", this.userId).eq("name", name).maybeSingle();
    if (error) fail(`read ${name}`, error);
    return data?.data ?? null;
  }

  async saveState(name: string, value: J): Promise<void> {
    const { error } = await this.db.from("idt_state")
      .upsert({ user_id: this.userId, name, data: value, updated_at: new Date().toISOString() }, { onConflict: "user_id,name" });
    if (error) fail(`save ${name}`, error);
  }

  async stateNames(): Promise<string[]> {
    const { data, error } = await this.db.from("idt_state").select("name").eq("user_id", this.userId).order("name");
    if (error) fail("list the workspace", error);
    return (data ?? []).map((r) => r.name);
  }

  async appendJournal(entry: J): Promise<void> {
    const { error } = await this.db.from("idt_journal").insert({ user_id: this.userId, entry });
    if (error) fail("save the journal entry", error);
    this.journalCache = null;
  }

  /** The most recent 1,000 entries, oldest first: more than a day's rules ever need. */
  async readJournal(): Promise<J[]> {
    if (this.journalCache) return this.journalCache;
    const { data, error } = await this.db.from("idt_journal").select("entry").eq("user_id", this.userId)
      .order("id", { ascending: false }).limit(1000);
    if (error) fail("read the journal", error);
    this.journalCache = (data ?? []).map((r) => r.entry as J).reverse();
    return this.journalCache;
  }

  async listRuns(): Promise<J[]> {
    const { data, error } = await this.db.from("idt_backtests").select("id, name, created_at, config, summary")
      .eq("user_id", this.userId).order("created_at", { ascending: false }).order("id").limit(200);
    if (error) fail("read the saved backtests", error);
    return data ?? [];
  }

  async saveRun(run: { name: string; config: J; summary: J; result: J }): Promise<string> {
    const { data, error } = await this.db.from("idt_backtests")
      .insert({ user_id: this.userId, name: run.name.slice(0, 160), config: run.config, summary: run.summary, result: run.result })
      .select("id").single();
    if (error) fail("save the backtest", error);
    return data.id;
  }

  async loadRun(id: string): Promise<J | null> {
    const { data, error } = await this.db.from("idt_backtests").select("id, name, created_at, result")
      .eq("user_id", this.userId).eq("id", id).maybeSingle();
    if (error) fail("open the saved backtest", error);
    return data ? { ...(data.result as J), id: data.id, name: data.name, created_at: data.created_at } : null;
  }

  async deleteRun(id: string): Promise<void> {
    const { error } = await this.db.from("idt_backtests").delete().eq("user_id", this.userId).eq("id", id);
    if (error) fail("delete the saved backtest", error);
  }
}

/** The Dhan access token. Kept in a table the browser cannot read; only this server code reaches it. */
export class DhanSessions implements SessionStore {
  private loaded: Promise<DhanSession | null> | null = null;

  constructor(private userId: string) {}

  private async admin() {
    const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
    return supabaseAdmin;
  }

  load(): Promise<DhanSession | null> {
    if (!process.env["SUPABASE_URL"] || !process.env["SUPABASE_SERVICE_ROLE_KEY"]) {
      return Promise.resolve(null);
    }
    this.loaded ??= (async () => {
      const { data, error } = await (await this.admin()).from("idt_secrets").select("dhan_session").eq("user_id", this.userId).maybeSingle();
      if (error) fail("read the Dhan session", error);
      const s = data?.dhan_session as J;
      return s && s.access_token && s.expires_at ? (s as DhanSession) : null;
    })();
    return this.loaded;
  }

  async save(session: DhanSession | null): Promise<void> {
    if (!process.env["SUPABASE_URL"] || !process.env["SUPABASE_SERVICE_ROLE_KEY"]) {
      if (session === null) {
        this.loaded = Promise.resolve(null);
        return;
      }
      throw new DataError("Add SUPABASE_SERVICE_ROLE_KEY in your project environment settings to save Dhan broker sessions.");
    }
    const { error } = await (await this.admin()).from("idt_secrets")
      .upsert({ user_id: this.userId, dhan_session: session as J, updated_at: new Date().toISOString() }, { onConflict: "user_id" });
    if (error) fail("save the Dhan session", error);
    this.loaded = Promise.resolve(session);
  }
}

const demoFiles = new Map<string, string>();

/** Recorded market data for demo mode. Files are public sample data, so they are cached for every request. */
export function demoLoader(db: Db): (rel: string) => Promise<string> {
  const local = localDemoLoader();
  return async (rel) => {
    const hit = demoFiles.get(rel);
    if (hit !== undefined) return hit;
    const { data, error } = await db.from("idt_demo_files").select("content").eq("path", rel).maybeSingle();
    if (!error && data) {
      demoFiles.set(rel, data.content);
      return data.content;
    }
    return local(rel);
  };
}

/** Local fallback demo loader reading recorded market files from tests/fixtures/data. */
export function localDemoLoader(): (rel: string) => Promise<string> {
  return async (rel) => {
    const hit = demoFiles.get(rel);
    if (hit !== undefined) return hit;
    const { readFile } = await import("node:fs/promises");
    const path = await import("node:path");
    const full = path.resolve(process.cwd(), "tests/fixtures/data", rel);
    try {
      const content = await readFile(full, "utf8");
      demoFiles.set(rel, content);
      return content;
    } catch {
      throw new DataError(`No demo data for this (${rel}). Connect Dhan in Settings for live data.`);
    }
  };
}

