import { useCallback, useEffect, useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { supabase } from "@/integrations/supabase/client";
import { LINK_EXPIRED, LINK_INVALID, isRecoveryPending, markRecoveryPending, readAuthLink, type AuthLink } from "@/lib/idt/auth";

const NO_LINK: AuthLink = { recovery: false, tokenHash: null, error: null };

export interface SessionState {
  /** undefined while it is being read, null when signed out. */
  session: Session | null | undefined;
  /** The visitor arrived from a password-reset email and must be shown the new-password form. */
  recovery: boolean;
  /** Why the emailed link failed, in plain words. */
  linkError: string | null;
  endRecovery: () => void;
}

/** Tracks the signed-in session and whether the visitor arrived from a password-reset email. */
export function useSessionState(): SessionState {
  // Read before the sign-in library runs: it removes the link details from the address once it has used them.
  const [link] = useState<AuthLink>(() => (typeof window === "undefined" ? NO_LINK : readAuthLink(window.location.href)));
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  const [recovery, setRecovery] = useState(() => link.recovery || (!link.error && !link.tokenHash && isRecoveryPending()));
  const [linkError, setLinkError] = useState(link.error);

  useEffect(() => {
    if (link.error || link.tokenHash) window.history.replaceState(null, "", window.location.pathname);
    const { data } = supabase.auth.onAuthStateChange((event, next) => {
      setSession(next);
      if (event === "PASSWORD_RECOVERY") {
        markRecoveryPending(true);
        setRecovery(true);
      }
    });
    if (link.tokenHash) {
      void supabase.auth.verifyOtp({ token_hash: link.tokenHash, type: "recovery" }).then(({ data: d, error }) => {
        if (error) {
          markRecoveryPending(false);
          setLinkError(/expired|invalid/i.test(error.message) ? LINK_EXPIRED : LINK_INVALID);
          void supabase.auth.getSession().then((r) => setSession(r.data.session));
        } else {
          markRecoveryPending(true);
          setRecovery(true);
          setSession(d.session);
        }
      });
    } else {
      void supabase.auth.getSession().then(({ data: d }) => {
        setSession(d.session);
        // the link said "reset" but produced no sign-in: it was not accepted
        if (link.recovery && !d.session) setLinkError(LINK_EXPIRED);
      });
    }
    return () => data.subscription.unsubscribe();
  }, [link]);

  const endRecovery = useCallback(() => {
    markRecoveryPending(false);
    setRecovery(false);
    setLinkError(null);
  }, []);
  return { session, recovery, linkError, endRecovery };
}

/** The signed-in session: undefined while it is being read, null when signed out. */
export function useSession(): Session | null | undefined {
  const [session, setSession] = useState<Session | null | undefined>(undefined);
  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((_event, next) => setSession(next));
    void supabase.auth.getSession().then(({ data: d }) => setSession(d.session));
    return () => data.subscription.unsubscribe();
  }, []);
  return session;
}
