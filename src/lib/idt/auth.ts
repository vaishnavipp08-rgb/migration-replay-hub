// Password sign-in helpers: what an emailed link means, and the calls that request and save a password.
import { supabase } from "@/integrations/supabase/client";

export const RESET_PATH = "/reset-password";
export const MIN_PASSWORD = 8;
/** The deployed site that emailed links must open. */
export const PUBLIC_APP_URL = "https://migration-replay-hub.lovable.app";
const RECOVERY_KEY = "idt.auth.password-recovery";

/** The site address to put in emails: the public site, except when testing on this computer. */
export function authSiteUrl(): string {
  const configured = (import.meta.env["VITE_APP_URL"] as string | undefined)?.trim();
  if (configured) return configured.replace(/\/+$/, "");
  if (typeof window === "undefined") return PUBLIC_APP_URL;
  const { hostname, origin } = window.location;
  if (hostname === "localhost" || hostname === "127.0.0.1") return origin;
  return PUBLIC_APP_URL;
}

/** Where the password-reset email link opens. */
export function resetRedirectUrl(): string {
  return `${authSiteUrl()}${RESET_PATH}`;
}

/** Remembers that the visitor still has to choose a new password, even after a page reload. */
export function markRecoveryPending(pending: boolean): void {
  try {
    if (pending) sessionStorage.setItem(RECOVERY_KEY, "1");
    else sessionStorage.removeItem(RECOVERY_KEY);
  } catch { /* storage can be off; the page still works */ }
}

export function isRecoveryPending(): boolean {
  try { return sessionStorage.getItem(RECOVERY_KEY) === "1"; } catch { return false; }
}

export const LINK_EXPIRED = "This password link has expired or was already used. Each link works once, and a newer email cancels the older ones. Send yourself a new link below and open the newest email.";
export const LINK_INVALID = "This password link could not be used. Send yourself a new link below and open the newest email.";

export interface AuthLink {
  /** The address came from a password-reset email. */
  recovery: boolean;
  /** One-time code carried by some reset emails (?token_hash=...). */
  tokenHash: string | null;
  /** Why the link failed, in plain words; null when it did not fail. */
  error: string | null;
}

/** Reads what the sign-in service put in the address after an emailed link was opened. */
export function readAuthLink(href: string): AuthLink {
  const url = new URL(href, "http://localhost");
  const hash = new URLSearchParams(url.hash.replace(/^#/, ""));
  const pick = (k: string) => hash.get(k) ?? url.searchParams.get(k);
  const code = pick("error_code");
  const description = pick("error_description");
  const failed = !!(pick("error") || code || description);
  const expired = code === "otp_expired" || /expired|invalid/i.test(description ?? "");
  const tokenHash = url.searchParams.get("type") === "recovery" ? url.searchParams.get("token_hash") : null;
  return {
    recovery: !failed && (pick("type") === "recovery" || tokenHash !== null),
    tokenHash: failed ? null : tokenHash,
    error: failed ? (expired ? LINK_EXPIRED : LINK_INVALID) : null,
  };
}

/** Why two typed passwords cannot be saved, or null when they can. */
export function passwordProblem(password: string, confirm: string): string | null {
  if (password.length < MIN_PASSWORD) return `Use at least ${MIN_PASSWORD} characters.`;
  if (password !== confirm) return "The two passwords do not match.";
  return null;
}

/** Emails a reset link that opens this site's own "Set a new password" page. */
export async function requestPasswordReset(email: string): Promise<string | null> {
  const { error } = await supabase.auth.resetPasswordForEmail(email.trim(), { redirectTo: resetRedirectUrl() });
  if (!error) return null;
  if (error.status === 429 || /rate limit|security purposes/i.test(error.message)) {
    return "Too many emails were requested in a short time. Wait a few minutes, then try once more.";
  }
  return error.message;
}

/** Saves a new password for whoever is signed in. `current` is sent only when given (not on the reset page). */
export async function savePassword(password: string, current?: string): Promise<string | null> {
  const { error } = await supabase.auth.updateUser(current ? { password, current_password: current } : { password });
  if (!error) return null;
  if (/current password/i.test(error.message)) return "Your current password is needed and it was missing or wrong. Type it in the first box, or use \"Forgot password\" on the sign-in screen.";
  if (/different from the old/i.test(error.message)) return "That is already your password. Choose a different one.";
  if (/session|jwt|not authenticated/i.test(error.message)) return LINK_EXPIRED;
  return error.message;
}
