import { useState } from "react";
import { LovableMark } from "@lovable.dev/cloud-auth-js/react";
import { lovable } from "@/integrations/lovable/index";
import { isSupabaseConfigured, supabase } from "@/integrations/supabase/client";
import { Icons, Spinner } from "./ui";

function GoogleLogo() {
  return (
    <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 24 24" width="18" height="18" aria-hidden="true">
      <path fill="#4285F4" d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z" />
      <path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z" />
      <path fill="#FBBC05" d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z" />
      <path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z" />
    </svg>
  );
}

/** Shown in place of the app while nobody is signed in. */
export function SignIn({ initialError = null, onClearInitialError }: { initialError?: string | null; onClearInitialError?: () => void } = {}) {
  const [mode, setMode] = useState<"in" | "up" | "reset">(() => (initialError ? "reset" : "in"));
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(initialError);
  const [notice, setNotice] = useState<string | null>(null);
  const cloudEnabled = isSupabaseConfigured();
  const lovableOAuthAvailable =
    cloudEnabled &&
    typeof window !== "undefined" &&
    /\.(lovable\.app|lovableproject\.com|lovable\.dev)$/i.test(window.location.hostname);

  const oauth = async (provider: "google" | "lovable") => {
    setError(null);
    onClearInitialError?.();
    if (!cloudEnabled) {
      await supabase.auth.signInWithPassword({ email: "trader@local.app", password: "local-dev-password" });
      return;
    }
    const result = await lovable.auth.signInWithOAuth(provider, { redirect_uri: window.location.origin });
    if (result.error) setError(result.error.message || "Sign-in did not complete. Please try again.");
  };

  const switchMode = (next: "in" | "up" | "reset") => {
    setMode(next);
    setError(null);
    setNotice(null);
    onClearInitialError?.();
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    onClearInitialError?.();
    const cleanEmail = email.trim();
    setBusy(true);
    try {
      if (mode === "in") {
        const { error: err } = await supabase.auth.signInWithPassword({ email: cleanEmail, password });
        if (err) {
          const code = (err as { code?: string }).code;
          if (code === "invalid_credentials" || /invalid login credentials/i.test(err.message)) {
            setError(
              "Invalid email or password. If you originally signed in with Google or Lovable (or forgot your password), click \"Reset or set password\" below to set an email password for your existing owner account.",
            );
          } else {
            setError(err.message);
          }
        }
      } else if (mode === "up") {
        const { data, error: err } = await supabase.auth.signUp({
          email: cleanEmail,
          password,
          options: { emailRedirectTo: window.location.origin },
        });
        if (err) {
          setError(err.message);
        } else if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
          setNotice("An account with this email already exists. Switch to Sign in or use \"Reset or set password\".");
        } else if (!data.session) {
          setNotice("Check your email and open the confirmation link to finish creating your account.");
        }
      } else {
        const redirectTo = typeof window !== "undefined" ? window.location.origin : undefined;
        const { error: err } = await supabase.auth.resetPasswordForEmail(
          cleanEmail,
          redirectTo ? { redirectTo } : undefined,
        );
        if (err) {
          setError(err.message);
        } else {
          setNotice(
            "Password reset instructions have been sent if that account exists. Open the link in your email (check spam/promotions if needed) to set a new password and sign in.",
          );
        }
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="signin">
      <section className="card stack" style={{ width: "100%", maxWidth: 400, padding: 28, gap: 16 }}>
        <div className="brand" style={{ padding: 0 }}><span className="brand-mark">{Icons.logo}</span>Indian Day Trader</div>
        <p className="small text-2" style={{ margin: 0 }}>
          A private trading desk: plan the exit first, size from the loss, pass the risk check. It never places orders.
        </p>
        {lovableOAuthAvailable && mode !== "reset" && (
          <>
            <button type="button" className="btn provider-btn google-btn" onClick={() => void oauth("google")}><GoogleLogo />Continue with Google</button>
            <button type="button" className="btn provider-btn" onClick={() => void oauth("lovable")}><LovableMark style={{ width: 18, height: 18 }} />Continue with Lovable</button>
            <div className="row small muted" style={{ flexWrap: "nowrap" }}><hr style={{ flex: 1, border: 0, borderTop: "1px solid var(--border)" }} />or<hr style={{ flex: 1, border: 0, borderTop: "1px solid var(--border)" }} /></div>
          </>
        )}
        {!cloudEnabled && (
          <button type="button" className="btn btn-primary" onClick={() => void oauth("google")}>Continue in Local Mode</button>
        )}
        <form className="stack" style={{ gap: 12 }} onSubmit={(e) => void submit(e)}>
          <div className="field"><label htmlFor="signin-email">Email</label>
            <input id="signin-email" className="input" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
          </div>
          {mode !== "reset" && (
            <div className="field"><label htmlFor="signin-password">Password</label>
              <input id="signin-password" className="input" type="password" autoComplete={mode === "in" ? "current-password" : "new-password"} required minLength={8}
                value={password} onChange={(e) => setPassword(e.target.value)} />
            </div>
          )}
          <button className="btn btn-primary" disabled={busy}>
            {busy ? <Spinner /> : mode === "in" ? "Sign in" : mode === "up" ? "Create account" : "Send password reset link"}
          </button>
        </form>
        {error && <div className="error" role="alert">{error}</div>}
        {notice && <div className="banner pass small" role="status">{notice}</div>}
        <div className="stack" style={{ gap: 6 }}>
          {cloudEnabled && mode !== "reset" && (
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => switchMode("reset")}>
              Forgot or never set a password? Reset or set password
            </button>
          )}
          <button type="button" className="btn btn-sm btn-ghost" onClick={() => switchMode(mode === "in" ? "up" : "in")}>
            {mode === "in" ? "New here? Create an account" : "Back to Sign in"}
          </button>
        </div>
        <p className="small muted" style={{ margin: 0 }}>The first account to sign in becomes the owner of this app. Other accounts are turned away.</p>
      </section>
    </div>
  );
}

/** Shown when the owner opens a Supabase password recovery link to choose a new password. */
export function SetPasswordScreen({ onDone }: { onDone: () => void }) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (password.length < 8) {
      setError("Password must be at least 8 characters.");
      return;
    }
    if (password !== confirm) {
      setError("Passwords do not match.");
      return;
    }
    setBusy(true);
    try {
      const { error: err } = await supabase.auth.updateUser({ password });
      if (err) {
        setError(err.message || "Could not update password. Your reset link may have expired—request a new one below.");
      } else {
        if (typeof window !== "undefined" && (window.location.hash.includes("type=recovery") || window.location.search.includes("type=recovery"))) {
          window.history.replaceState(null, "", window.location.pathname);
        }
        setSaved(true);
      }
    } finally {
      setBusy(false);
    }
  };

  const retryFromSignIn = async () => {
    await supabase.auth.signOut();
    onDone();
  };

  return (
    <div className="signin">
      <section className="card stack" style={{ width: "100%", maxWidth: 400, padding: 28, gap: 16 }}>
        <div className="brand" style={{ padding: 0 }}><span className="brand-mark">{Icons.logo}</span>Indian Day Trader</div>
        {saved ? (
          <>
            <div className="banner pass small" role="status">
              Your new password has been saved. You can now sign in with your email and this password.
            </div>
            <button type="button" className="btn btn-primary" onClick={onDone}>
              Continue to Trading Desk
            </button>
          </>
        ) : (
          <>
            <p className="small text-2" style={{ margin: 0 }}>
              Set a new password for your owner account. Once saved, you can sign in with your email and this password.
            </p>
            <form className="stack" style={{ gap: 12 }} onSubmit={(e) => void submit(e)}>
              <div className="field"><label htmlFor="recovery-password">New password</label>
                <input id="recovery-password" className="input" type="password" autoComplete="new-password" required minLength={8}
                  value={password} onChange={(e) => setPassword(e.target.value)} />
              </div>
              <div className="field"><label htmlFor="recovery-confirm">Confirm password</label>
                <input id="recovery-confirm" className="input" type="password" autoComplete="new-password" required minLength={8}
                  value={confirm} onChange={(e) => setConfirm(e.target.value)} />
              </div>
              <button className="btn btn-primary" disabled={busy}>{busy ? <Spinner /> : "Save password"}</button>
            </form>
            {error && <div className="error" role="alert">{error}</div>}
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => void retryFromSignIn()}>
              Link expired or want to sign in again? Back to Sign in
            </button>
          </>
        )}
      </section>
    </div>
  );
}
