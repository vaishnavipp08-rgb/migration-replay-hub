import { useState } from "react";
import { passwordProblem, savePassword } from "@/lib/idt/auth";
import { Spinner } from "./ui";

/** Settings: lets the signed-in owner set or change the email password. */
export function ChangePassword() {
  const [open, setOpen] = useState(false);
  const [current, setCurrent] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const problem = passwordProblem(password, confirm);
    if (problem) { setMsg({ ok: false, text: problem }); return; }
    setBusy(true);
    setMsg(null);
    try {
      const error = await savePassword(password, current || undefined);
      if (error) setMsg({ ok: false, text: error });
      else {
        setMsg({ ok: true, text: "Password saved. You can now sign in with your email and this password." });
        setCurrent(""); setPassword(""); setConfirm(""); setOpen(false);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="stack" style={{ gap: 10 }}>
      <div>
        <button type="button" className="btn btn-sm" onClick={() => { setOpen(!open); setMsg(null); }}>
          {open ? "Cancel" : "Set or change password"}
        </button>
      </div>
      {open && (
        <form className="stack" style={{ gap: 10, maxWidth: 360 }} onSubmit={(e) => void submit(e)}>
          <div className="field"><label htmlFor="pw-current">Current password</label>
            <input id="pw-current" className="input" type="password" autoComplete="current-password" value={current} onChange={(e) => setCurrent(e.target.value)} />
            <span className="small muted">Leave empty if you have only ever signed in with Google or Lovable.</span>
          </div>
          <div className="field"><label htmlFor="pw-new">New password</label>
            <input id="pw-new" className="input" type="password" autoComplete="new-password" required value={password} onChange={(e) => setPassword(e.target.value)} />
          </div>
          <div className="field"><label htmlFor="pw-confirm">Confirm new password</label>
            <input id="pw-confirm" className="input" type="password" autoComplete="new-password" required value={confirm} onChange={(e) => setConfirm(e.target.value)} />
          </div>
          <div><button className="btn btn-sm btn-primary" disabled={busy}>{busy ? <Spinner /> : "Save password"}</button></div>
        </form>
      )}
      {msg && <div className={msg.ok ? "banner pass small" : "error"} role={msg.ok ? "status" : "alert"}>{msg.text}</div>}
    </div>
  );
}
