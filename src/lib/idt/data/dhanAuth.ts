/* eslint-disable @typescript-eslint/no-explicit-any */
// Dhan session: exchange client ID + PIN + daily TOTP for a 24-hour access token.
// The client ID and PIN are project secrets. The TOTP is typed by the owner once a day and never stored.
// The resulting token is kept server-side until it expires. A manual DHAN_ACCESS_TOKEN secret overrides it.
import { DataError, IST_OFFSET_MS, iso, parseIso, type J } from "../engine/util";

const AUTH_URL = "https://auth.dhan.co/app/generateAccessToken";
const EXPIRY_MARGIN = 5 * 60_000; // treat a token as expired slightly early
const MIN_LOGIN_INTERVAL = 5000; // ms between attempts (Dhan may lock repeated failures)
let lastAttempt = 0;

export interface DhanEnv {
  clientId: string;
  pin: string;
  manualToken: string;
}

export interface DhanSession {
  client_id: string;
  access_token: string;
  expires_at: string;
  client_name: string | null;
  created_at: string;
}

export interface SessionStore {
  load(): Promise<DhanSession | null>;
  save(session: DhanSession | null): Promise<void>;
}

/** Dhan returns expiryTime as an IST timestamp; fall back to now + 24h if it can't be read. */
export function parseExpiry(value: unknown, now: number): number {
  if (value) {
    const text = String(value).trim();
    if (/^\d+$/.test(text)) {
      const n = Number(text);
      return n > 1e11 ? n : n * 1000;
    }
    try {
      return parseIso(text);
    } catch {
      /* fall through */
    }
  }
  return now + 24 * 3600_000;
}

const valid = (s: DhanSession | null, now: number): boolean => !!s && parseIso(s.expires_at) - EXPIRY_MARGIN > now;

/** [client id, access token] to use for API calls, or null if there is no valid session. */
export function currentCredentials(env: DhanEnv, session: DhanSession | null, now: number): [string, string] | null {
  if (env.clientId && env.manualToken) return [env.clientId, env.manualToken];
  return session && valid(session, now) ? [session.client_id, session.access_token] : null;
}

export function status(env: DhanEnv, session: DhanSession | null, now: number): J {
  const out = { client_id_set: !!env.clientId, pin_set: !!env.pin, totp_login_available: !!(env.clientId && env.pin) };
  if (env.clientId && env.manualToken) {
    return { ...out, connected: true, source: "env", expires_at: null, expires_in_seconds: null,
             message: "Using the manual Dhan access token saved in this project's secrets." };
  }
  if (session && valid(session, now)) {
    const left = Math.trunc((parseIso(session.expires_at) - now) / 1000);
    return { ...out, connected: true, source: "totp", client_name: session.client_name, expires_at: session.expires_at,
             expires_in_seconds: left, message: `Dhan session active for ${Math.floor(left / 3600)}h ${Math.floor((left % 3600) / 60)}m.` };
  }
  const message = session ? "Dhan session expired. Enter today's TOTP to reconnect."
    : out.totp_login_available ? "Not connected. Enter the 6-digit TOTP from your authenticator app."
    : "Add your Dhan client ID and PIN to this project's secrets, then enter your TOTP.";
  return { ...out, connected: false, source: null, expires_at: session ? session.expires_at : null,
           expires_in_seconds: session ? 0 : null, message };
}

/** Exchanges the TOTP for a token and stores it. Throws DataError with a user-facing message on failure. */
export async function login(env: DhanEnv, store: SessionStore, totp: string, now: number, fetchFn: typeof fetch = fetch): Promise<J> {
  const code = (totp || "").trim();
  if (!/^\d{6}$/.test(code)) throw new DataError("TOTP must be the 6-digit code from your authenticator app.");
  if (!(env.clientId && env.pin)) {
    throw new DataError("Add your Dhan client ID and PIN to this project's secrets before logging in with TOTP.");
  }
  const wait = MIN_LOGIN_INTERVAL - (Date.now() - lastAttempt);
  if (wait > 0) throw new DataError(`Please wait ${Math.ceil(wait / 1000)}s before trying again.`);
  lastAttempt = Date.now();

  const url = `${AUTH_URL}?${new URLSearchParams({ dhanClientId: env.clientId, pin: env.pin, totp: code })}`;
  let resp: Response;
  try {
    resp = await fetchFn(url, { method: "POST", signal: AbortSignal.timeout(20_000) });
  } catch (exc) {
    throw new DataError(`Could not reach Dhan: ${exc instanceof Error ? exc.message : String(exc)}`);
  }
  let body: J = {};
  try {
    body = await resp.json();
  } catch {
    body = {};
  }
  const token = body && typeof body === "object" ? body.accessToken : null;
  if (resp.status !== 200 || !token) {
    const reason = body && typeof body === "object" ? body.errorMessage || body.message || body.error : null;
    throw new DataError(`Dhan rejected the login: ${reason || `HTTP ${resp.status}`}. Check the TOTP (codes change every 30s), ` +
      "your PIN, and that TOTP is enabled on web.dhan.co.");
  }
  const session: DhanSession = {
    client_id: String(body.dhanClientId || env.clientId), access_token: String(token),
    expires_at: iso(parseExpiry(body.expiryTime, Date.now())), client_name: body.dhanClientName ?? null, created_at: iso(Date.now()),
  };
  await store.save(session);
  return status(env, session, now);
}

export { IST_OFFSET_MS };
