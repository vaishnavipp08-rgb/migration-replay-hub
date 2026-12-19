import { useState } from "react";
import { LovableMark } from "@lovable.dev/cloud-auth-js/react";
import { lovable } from "@/integrations/lovable/index";
import { supabase } from "@/integrations/supabase/client";
import { MIN_PASSWORD } from "@/lib/idt/auth";
import { ResetRequest } from "./ResetPassword";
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
export function SignIn() {
  const [mode, setMode] = useState<"in" | "up" | "reset">("in");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const oauth = async (provider: "google" | "lovable") => {
    setError(null);
    const result = await lovable.auth.signInWithOAuth(provider, { redirect_uri: window.location.origin });
    if (result.error) setError(result.error.message || "Sign-in did not complete. Please try again.");
  };

  const switchMode = (next: "in" | "up" | "reset") => {
    setMode(next);
    setError(null);
    setNotice(null);
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setNotice(null);
    const cleanEmail = email.trim();
    setBusy(true);
    try {
      if (mode === "in") {
        const { error: err } = await supabase.auth.signInWithPassword({ email: cleanEmail, password });
        if (!err) return;
        if (err.code === "invalid_credentials" || /invalid login credentials/i.test(err.message)) {
          setError("That email and password do not match. If you normally use the Google button, this account has no password yet: choose \"Forgot or never set a password?\" below to create one.");
        } else if (err.code === "email_not_confirmed") {
          setError("This email has not been confirmed yet. Open the confirmation email we sent, then sign in.");
        } else setError(err.message);
      } else {
        const { data, error: err } = await supabase.auth.signUp({ email: cleanEmail, password, options: { emailRedirectTo: window.location.origin } });
        if (err) setError(err.message);
        else if (data.user && data.user.identities?.length === 0) {
          setNotice("An account with this email already exists. Use the Google button, or \"Forgot or never set a password?\" to create a password for it.");
        } else if (!data.session) setNotice("Check your email and open the confirmation link to finish creating your account.");
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="signin">
      <section className="card stack" style={{ width: "100%", maxWidth: 400, padding: 28, gap: 16 }}>
        <div className="brand" style={{ padding: 0 }}><span className="brand-mark">{Icons.logo}</span>Indian Day Trader</div>
        {mode === "reset" ? (
          <>
            <h1 style={{ margin: 0, fontSize: 20 }}>Reset or set your password</h1>
            <p className="small text-2" style={{ margin: 0 }}>Enter your account's email. We will send a link that opens a page to choose a new password. This also works if you have only used the Google button so far.</p>
            <ResetRequest initialEmail={email.trim()} />
            <button type="button" className="btn btn-sm btn-ghost" onClick={() => switchMode("in")}>Back to sign in</button>
          </>
        ) : (
          <>
            <p className="small text-2" style={{ margin: 0 }}>
              A private trading desk: plan the exit first, size from the loss, pass the risk check. It never places orders.
            </p>
            <button type="button" className="btn provider-btn google-btn" onClick={() => void oauth("google")}><GoogleLogo />Continue with Google</button>
            <button type="button" className="btn provider-btn" onClick={() => void oauth("lovable")}><LovableMark style={{ width: 18, height: 18 }} />Continue with Lovable</button>
            <div className="row small muted" style={{ flexWrap: "nowrap" }}><hr style={{ flex: 1, border: 0, borderTop: "1px solid var(--border)" }} />or<hr style={{ flex: 1, border: 0, borderTop: "1px solid var(--border)" }} /></div>
            <form className="stack" style={{ gap: 12 }} onSubmit={(e) => void submit(e)}>
              <div className="field"><label htmlFor="signin-email">Email</label>
                <input id="signin-email" className="input" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
              </div>
              <div className="field"><label htmlFor="signin-password">Password</label>
                <input id="signin-password" className="input" type="password" autoComplete={mode === "in" ? "current-password" : "new-password"} required minLength={mode === "up" ? MIN_PASSWORD : undefined}
                  value={password} onChange={(e) => setPassword(e.target.value)} />
              </div>
              <button className="btn btn-primary" disabled={busy}>{busy ? <Spinner /> : mode === "in" ? "Sign in" : "Create account"}</button>
            </form>
            {error && <div className="error" role="alert">{error}</div>}
            {notice && <div className="banner pass small" role="status">{notice}</div>}
            <div className="stack" style={{ gap: 6 }}>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => switchMode("reset")}>Forgot or never set a password?</button>
              <button type="button" className="btn btn-sm btn-ghost" onClick={() => switchMode(mode === "in" ? "up" : "in")}>
                {mode === "in" ? "New here? Create an account" : "Have an account? Sign in"}
              </button>
            </div>
            <p className="small muted" style={{ margin: 0 }}>The first account to sign in becomes the owner of this app. Other accounts are turned away.</p>
          </>
        )}
      </section>
    </div>
  );
}
