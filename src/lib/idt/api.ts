// API client. The screens always talk to this app's own hosted /api with the signed-in session.
// (An older build could be pointed at a server on the owner's computer; a saved address from that
// build made every screen fail with "Failed to fetch", so it is cleared here and no longer used.)
import { supabase } from "@/integrations/supabase/client";

const OLD_KEY = "idt.connection";
let cleared = false;

export class ApiError extends Error {
  constructor(message: string, public status: number) {
    super(message);
  }
}

function forgetOldServer(): void {
  if (cleared) return;
  cleared = true;
  try {
    localStorage.removeItem(OLD_KEY);
  } catch {
    /* storage unavailable */
  }
}

async function bearer(): Promise<string> {
  const { data } = await supabase.auth.getSession();
  return data.session?.access_token ?? "";
}

export async function api<T>(path: string, init: RequestInit & { json?: unknown } = {}): Promise<T> {
  forgetOldServer();
  const token = await bearer();
  const { json, ...rest } = init;
  let res: Response;
  try {
    res = await fetch(`/api${path}`, {
      ...rest,
      method: rest.method ?? (json !== undefined ? "POST" : "GET"),
      headers: {
        ...(json !== undefined ? { "Content-Type": "application/json" } : {}),
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
        ...rest.headers,
      },
      ...(json !== undefined ? { body: JSON.stringify(json) } : {}),
    });
  } catch (err) {
    if (rest.signal?.aborted || (err instanceof Error && err.name === "AbortError")) {
      throw err;
    }
    // the browser could not reach the server at all (offline, or the connection dropped)
    throw new ApiError("Could not reach the app's server. Check your internet connection, then try again.", 0);
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    /* empty body */
  }
  if (!res.ok) {
    const b = body as { error?: string; detail?: string } | null;
    const msg = b?.error ?? b?.detail ?? `The server answered with an error (${res.status}). Please try again.`;
    throw new ApiError(res.status === 401 ? "Your session has ended. Please sign in again." : msg, res.status);
  }
  return body as T;
}

export async function eventsUrl(interval = 15): Promise<string> {
  return `/api/events?interval=${interval}&token=${encodeURIComponent(await bearer())}`;
}
