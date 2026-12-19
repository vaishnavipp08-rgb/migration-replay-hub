import { useCallback, useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";

function hasRecoveryParams(): boolean {
  if (typeof window === "undefined") return false;
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  const search = new URLSearchParams(window.location.search);
  return hash.get("type") === "recovery" || search.get("type") === "recovery";
}

function consumeUrlAuthError(): string | null {
  if (typeof window === "undefined") return null;
  const hash = new URLSearchParams(window.location.hash.replace(/^#/, ""));
  const search = new URLSearchParams(window.location.search);
  const err = hash.get("error") || search.get("error");
  const code = hash.get("error_code") || search.get("error_code");
  const desc = hash.get("error_description") || search.get("error_description");
  if (!err && !code && !desc) return null;

  // Clean error params from the address bar while keeping the pathname.
  window.history.replaceState(null, "", window.location.pathname);

  if (code === "otp_expired" || /expired/i.test(desc ?? "")) {
    return "This password reset link has expired or was already used. Request a new reset link below.";
  }
  return desc ? desc.replace(/\+/g, " ") : "This password reset link is invalid. Request a new reset link below.";
}

function consumeTokenHashRecovery(): string | null {
  if (typeof window === "undefined") return null;
  const search = new URLSearchParams(window.location.search);
  const tokenHash = search.get("token_hash");
  const type = search.get("type");
  if (tokenHash && type === "recovery") {
    search.delete("token_hash");
    search.delete("type");
    const nextSearch = search.toString();
    window.history.replaceState(null, "", window.location.pathname + (nextSearch ? `?${nextSearch}` : ""));
    return tokenHash;
  }
  return null;
}

export interface SessionState {
  session: Session | null | undefined;
  passwordRecovery: boolean;
  authUrlError: string | null;
  clearPasswordRecovery: () => void;
  clearAuthUrlError: () => void;
}

/** Tracks the signed-in session, URL auth errors, and whether the user arrived from a Supabase password-recovery link. */
export function useSessionState(): SessionState {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [passwordRecovery, setPasswordRecovery] = useState<boolean>(() => hasRecoveryParams());
  const [authUrlError, setAuthUrlError] = useState<string | null>(() => consumeUrlAuthError());

  useEffect(() => {
    const recovery = hasRecoveryParams();
    const tokenHash = consumeTokenHashRecovery();

    const { data } = supabase.auth.onAuthStateChange((event, next) => {
      setSession(next);
      if (event === "PASSWORD_RECOVERY") {
        setPasswordRecovery(true);
        setAuthUrlError(null);
      } else if (event === "SIGNED_OUT" || next === null) {
        setPasswordRecovery(false);
      }
    });

    if (tokenHash) {
      setPasswordRecovery(true);
      void supabase.auth.verifyOtp({ token_hash: tokenHash, type: "recovery" }).then(({ data: d, error }) => {
        if (error) {
          setPasswordRecovery(false);
          setAuthUrlError(
            /expired/i.test(error.message)
              ? "This password reset link has expired or was already used. Request a new reset link below."
              : error.message || "This password reset link is invalid. Request a new reset link below.",
          );
        } else if (d.session) {
          setSession(d.session);
        }
      });
    } else {
      void supabase.auth.getSession().then(({ data: d, error }) => {
        setSession(d.session);
        if (error && recovery) {
          setPasswordRecovery(false);
          setAuthUrlError(error.message || "This password reset link is invalid or expired. Request a new reset link below.");
        } else if (!d.session && !recovery) {
          setPasswordRecovery(false);
        }
      });
    }

    return () => data.subscription.unsubscribe();
  }, []);

  const clearPasswordRecovery = useCallback(() => {
    setPasswordRecovery(false);
  }, []);

  const clearAuthUrlError = useCallback(() => {
    setAuthUrlError(null);
  }, []);

  return { session, passwordRecovery, authUrlError, clearPasswordRecovery, clearAuthUrlError };
}

/** The signed-in session: undefined while it is being read, null when signed out. */
export function useSession(): Session | null | undefined {
  return useSessionState().session;
}
