// API client. By default it talks to this app's own /api with the signed-in session.
// A server URL + token saved in Settings points it at a self-hosted `idt serve` instead.
import { supabase } from "@/integrations/supabase/client";

const KEY = "idt.connection";

export interface Connection {
  url: string;
  token: string;
}

export class ApiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

export function getConnection(): Connection {
  try {
    const raw = localStorage.getItem(KEY);
    if (raw) {
      const c = JSON.parse(raw) as Partial<Connection>;
      return { url: String(c.url ?? ""), token: String(c.token ?? "") };
    }
  } catch {
    /* storage unavailable */
  }
  return { url: "", token: "" };
}

export function saveConnection(conn: Connection): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(conn));
  } catch {
    /* storage unavailable */
  }
}

/** Empty url = this app's built-in server. */
export function baseUrl(conn = getConnection()): string {
  return conn.url.replace(/\/+$/, "");
}

async function bearer(conn: Connection): Promise<string> {
  if (baseUrl(conn)) return conn.token;
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? "";
}

export async function api<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  const conn = getConnection();
  const token = await bearer(conn);
  const { json, ...rest } = init;
  const res = await fetch(`${baseUrl(conn)}/api${path}`, {
    ...rest,
    method: rest.method ?? (json !== undefined ? "POST" : "GET"),
    headers: {
      ...(json !== undefined ? { "Content-Type": "application/json" } : {}),
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...rest.headers,
    },
    ...(json !== undefined ? { body: JSON.stringify(json) } : {}),
  });
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    /* empty body */
  }
  if (!res.ok) {
    const b = body as { error?: string; detail?: string } | null;
    const msg = b?.error ?? b?.detail ?? `HTTP ${res.status}`;
    throw new ApiError(res.status === 401
      ? (baseUrl(conn) ? "Your own server rejected the token saved in Settings." : "Your session has ended. Please sign in again.")
      : msg, res.status);
  }
  return body as T;
}

export async function eventsUrl(interval = 15): Promise<string> {
  const conn = getConnection();
  return `${baseUrl(conn)}/api/events?interval=${interval}&token=${encodeURIComponent(await bearer(conn))}`;
}
