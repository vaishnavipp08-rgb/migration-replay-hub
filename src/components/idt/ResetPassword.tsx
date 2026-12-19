import { useState } from "react";
import type { Session } from "@supabase/supabase-js";
import { passwordProblem, requestPasswordReset, savePassword } from "@/lib/idt/auth";
import { Icons, Spinner } from "./ui";

/** Asks for an email address and sends a password link to it. */
export function ResetRequest({ initialEmail = "" }: { initialEmail?: string }) {
  const [email, setEmail] = useState(initialEmail);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setSent(false);
    try {
      const problem = await requestPasswordReset(email);
      if (problem) setError(problem);
      else setSent(true);
    } finally {
      setBusy(false);
    }
  };

  return (
    <>
      <form className="stack" style={{ gap: 12 }} onSubmit={(e) => void submit(e)}>
        <div className="field"><label htmlFor="reset-email">Email</label>
          <input id="reset-email" className="input" type="email" autoComplete="email" required value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <button className="btn btn-primary" disabled={busy}>{busy ? <Spinner /> : sent ? "Send another link" : "Send password link"}</button>
      </form>
      {error && <div className="error" role="alert">{error}</div>}
      {sent && (
        <div className="banner pass small" role="status">
          If an account uses this email, a link is on its way. Open the newest email (check Spam and Promotions), click the link once, and you will be asked for a new password.
        </div>
      )}
    </>
  );
}

/** The page a password-reset email opens: choose a new password, or ask for a fresh link when the old one failed. */
export function ResetPassword({ session, linkError, onDone }: { session: Session | null; linkError: string | null; onDone: () => void }) {
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const problem = passwordProblem(password, confirm);
    if (problem) { setError(problem); return; }
    setBusy(true);
    setError(null);
    try {
      const failed = await savePassword(password);
      if (failed) setError(failed);
      else setSaved(true);
    } finally {
      setBusy(false);
    }
  };

  const canSet = !!session && !linkError;
  return (
    <div className="signin">
      <section className="card stack" style={{ width: "100%", maxWidth: 400, padding: 28, gap: 16 }}>
        <div className="brand" style={{ padding: 0 }}><span className="brand-mark">{Icons.logo}</span>Indian Day Trader</div>
        {saved ? (
          <>
            <h1 style={{ margin: 0, fontSize: 20 }}>Password saved</h1>
            <div className="banner pass small" role="status">Your new password is saved. From now on you can sign in with {session?.user.email ?? "your email"} and this password.</div>
            <button type="button" className="btn btn-primary" onClick={onDone}>Continue to the app</button>
          </>
        ) : canSet ? (
          <>
            <h1 style={{ margin: 0, fontSize: 20 }}>Set a new password</h1>
            <p className="small text-2" style={{ margin: 0 }}>For {session.user.email}. At least 8 characters.</p>
            <form className="stack" style={{ gap: 12 }} onSubmit={(e) => void submit(e)}>
              <div className="field"><label htmlFor="new-password">New password</label>
                <input id="new-password" className="input" type="password" autoComplete="new-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
              </div>
              <div className="field"><label htmlFor="confirm-password">Confirm new password</label>
                <input id="confirm-password" className="input" type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
              </div>
              <button className="btn btn-primary" disabled={busy}>{busy ? <Spinner /> : "Save new password"}</button>
            </form>
            {error && <div className="error" role="alert">{error}</div>}
            <button type="button" className="btn btn-sm btn-ghost" onClick={onDone}>Cancel</button>
          </>
        ) : (
          <>
            <h1 style={{ margin: 0, fontSize: 20 }}>{linkError ? "This link no longer works" : "Reset your password"}</h1>
            {linkError
              ? <div className="error" role="alert">{linkError}</div>
              : <p className="small text-2" style={{ margin: 0 }}>Enter your email and we will send a link to set a new password.</p>}
            <ResetRequest initialEmail={session?.user.email ?? ""} />
            <button type="button" className="btn btn-sm btn-ghost" onClick={onDone}>{session ? "Back to the app" : "Back to sign in"}</button>
          </>
        )}
      </section>
    </div>
  );
}
