/* eslint-disable @typescript-eslint/no-explicit-any */
// Dhan's instrument list for live mode. The full list is tens of megabytes, so it is read as a stream twice a day,
// reduced to the rows the app can use and cached in Lovable Cloud, one row per bucket (see instruments.ts keyOf).
import { DataError, addDays, dateOf } from "../engine/util";
import { keyOf, partition, rowReader, underlyingOf, type Row } from "../data/instruments";
import type { Db } from "./store.server";

const SCRIP_MASTER_URL = "https://images.dhan.co/api-data/api-scrip-master.csv";
const CACHE_TTL = 12 * 3600_000;
const HORIZON_DAYS = 120; // contracts expiring further out are not needed for day trading

const localInstruments = new Map<string, unknown[]>();
let localRefreshedAt = 0;

async function buildInstrumentBuckets(): Promise<{
  buckets: Map<string, Row[]>;
  fno: Set<string>;
}> {
  const today = dateOf(Date.now());
  const horizon = addDays(today, HORIZON_DAYS);
  const read = rowReader();
  const buckets = new Map<string, Row[]>();
  const fno = new Set<string>();
  const take = (line: string) => {
    if (!line) return;
    const row = read(line);
    if (!row) return;
    if (row[1] === "D" && (row[5] === null || row[5] < today || row[5] > horizon)) return;
    const key = keyOf(row);
    if (!key) return;
    let list = buckets.get(key);
    if (!list) buckets.set(key, (list = []));
    list.push(row);
    if (row[1] === "D" && row[3] === "OPTSTK" && row[0] === "NSE") fno.add(underlyingOf(row[4]));
  };

  let resp: Response;
  try {
    resp = await fetch(SCRIP_MASTER_URL, { signal: AbortSignal.timeout(60_000) });
  } catch (exc) {
    throw new DataError(
      `Could not download Dhan's instrument list: ${exc instanceof Error ? exc.message : String(exc)}`,
    );
  }
  if (!resp.ok || !resp.body)
    throw new DataError(`Could not download Dhan's instrument list: HTTP ${resp.status}`);

  const reader = resp.body.pipeThrough(new TextDecoderStream()).getReader();
  let rest = "";
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    const lines = (rest + value).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) take(line);
  }
  take(rest);
  if (!buckets.size) throw new DataError("Dhan's instrument list came back empty");
  return { buckets, fno };
}

async function refreshLocalInstruments(): Promise<void> {
  try {
    const { buckets, fno } = await buildInstrumentBuckets();
    localInstruments.clear();
    for (const [k, rows] of buckets) localInstruments.set(k, rows);
    localInstruments.set("FNO", [...fno].sort());
    localRefreshedAt = Date.now();
  } catch {
    const { readFile } = await import("node:fs/promises");
    const path = await import("node:path");
    const csv = await readFile(
      path.resolve(process.cwd(), "tests/fixtures/data/scrip-master.csv"),
      "utf8",
    );
    const partitioned = partition(csv);
    localInstruments.clear();
    for (const [k, rows] of partitioned) localInstruments.set(k, rows);
    localRefreshedAt = Date.now();
  }
}

export async function refreshInstruments(): Promise<void> {
  if (!process.env["SUPABASE_URL"] || !process.env["SUPABASE_SERVICE_ROLE_KEY"]) {
    await refreshLocalInstruments();
    return;
  }
  const { supabaseAdmin } = await import("@/integrations/supabase/client.server");
  const { buckets, fno } = await buildInstrumentBuckets();

  const refreshed_at = new Date().toISOString();
  const all: { key: string; rows: any; refreshed_at: string }[] = [...buckets].map(
    ([key, rows]) => ({ key, rows, refreshed_at }),
  );
  all.push({ key: "FNO", rows: [...fno].sort(), refreshed_at }); // written last: its timestamp marks a complete refresh
  let batch: typeof all = [];
  let size = 0;
  const flush = async () => {
    if (!batch.length) return;
    const { error } = await supabaseAdmin
      .from("idt_instruments")
      .upsert(batch, { onConflict: "key" });
    if (error) {
      console.error(`[idt] instrument cache write failed: ${error.message}`);
      throw new Error("Could not save the instrument list");
    }
    batch = [];
    size = 0;
  };
  for (const item of all) {
    batch.push(item);
    size += item.rows.length;
    if (size > 4000 || batch.length >= 100) await flush();
  }
  await flush();
}

/** Reads one bucket of the cached list, refreshing the cache first when it is older than 12 hours. */
export function liveInstrumentLoader(db: Db | null): (key: string) => Promise<unknown[]> {
  let fresh: Promise<void> | null = null;
  if (!db) {
    const ensureLocal = async () => {
      if (localInstruments.size && Date.now() - localRefreshedAt < CACHE_TTL) return;
      await refreshLocalInstruments();
    };
    return async (key) => {
      fresh ??= ensureLocal();
      await fresh;
      return localInstruments.get(key) ?? [];
    };
  }
  const ensure = async () => {
    const { data } = await db
      .from("idt_instruments")
      .select("refreshed_at")
      .eq("key", "FNO")
      .maybeSingle();
    if (data && Date.now() - Date.parse(data.refreshed_at) < CACHE_TTL) return;
    await refreshInstruments();
  };
  return async (key) => {
    fresh ??= ensure();
    await fresh;
    const { data, error } = await db
      .from("idt_instruments")
      .select("rows")
      .eq("key", key)
      .maybeSingle();
    if (error) {
      console.error(`[idt] instrument cache read failed: ${error.message}`);
      if (localInstruments.size) return localInstruments.get(key) ?? [];
      throw new Error("Could not read the instrument list");
    }
    if (data?.rows) return data.rows as unknown[];
    if (localInstruments.size) return localInstruments.get(key) ?? [];
    return [];
  };
}

