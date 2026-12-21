"use client";
import Link from "next/link";
import { useState, type FormEvent } from "react";
import { api, ApiError } from "@/lib/client/api.ts";
import { EMAIL_RE, MIN_PASSWORD } from "../schema.ts";

/** Forgot password: the email, then the emailed 6-digit code with the new password. */
export function ResetPassword({ initialEmail = "" }: { initialEmail?: string }) {
  const [email, setEmail] = useState(initialEmail);
  const [sent, setSent] = useState(false);
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [fieldErr, setFieldErr] = useState<{ code?: string; password?: string }>({});
  const [done, setDone] = useState(false);
  const [busy, setBusy] = useState(false);

  async function ask(e: FormEvent) {
    e.preventDefault();
    setError(null);
    if (!EMAIL_RE.test(email.trim())) return setError("Enter your email, like name@example.com.");
    setBusy(true);
    try {
      await api("POST", "/api/auth/forgot", { email: email.trim() });
      setSent(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong.");
    }
    setBusy(false);
  }

  async function reset(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setFieldErr({});
    setBusy(true);
    try {
      await api("POST", "/api/auth/reset", { email: email.trim(), code, password });
      setDone(true);
    } catch (err) {
      if (err instanceof ApiError && err.fields) setFieldErr(err.fields);
      else setError(err instanceof Error ? err.message : "Something went wrong.");
    }
    setBusy(false);
  }

  if (done) {
    return (
      <div className="auth-card">
        <h2>Password changed</h2>
        <p className="muted">You were logged out everywhere. Log in with your new password.</p>
        <Link className="primary block" href={`/login?email=${encodeURIComponent(email.trim())}`}>Log in</Link>
      </div>
    );
  }

  if (!sent) {
    return (
      <form className="auth-card" noValidate aria-labelledby="forgotTitle" onSubmit={ask}>
        <h2 id="forgotTitle">Forgot your password?</h2>
        <p className="muted">Enter your email and we will send a 6-digit code to set a new one.</p>
        {error && <div className="summary-err" role="alert"><strong>{error}</strong></div>}
        <div className="field">
          <label htmlFor="f-email">Email</label>
          <input id="f-email" type="email" inputMode="email" autoComplete="username" autoCapitalize="none" spellCheck={false} autoFocus value={email} onChange={(e) => setEmail(e.target.value)} />
        </div>
        <button className="primary block" type="submit" disabled={busy} aria-busy={busy}>{busy ? "Sending…" : "Send code"}</button>
        <p className="switch-line muted"><Link href="/login">Back to log in</Link></p>
      </form>
    );
  }

  return (
    <form className="auth-card" noValidate aria-labelledby="resetTitle" onSubmit={reset}>
      <h2 id="resetTitle">Enter your code</h2>
      <p className="muted">If <b>{email.trim()}</b> has an account, we emailed a 6-digit code. It works once and expires in 15 minutes. Nothing there? Look in spam.</p>
      {error && <div className="summary-err" role="alert"><strong>{error}</strong></div>}
      <div className="field">
        <label htmlFor="r-code">Code</label>
        <input id="r-code" className="otp" inputMode="numeric" pattern="[0-9]*" maxLength={6} autoComplete="one-time-code" autoFocus value={code} aria-invalid={!!fieldErr.code}
          onChange={(e) => { setCode(e.target.value.replace(/\D/g, "").slice(0, 6)); setFieldErr({}); }} />
        <div className="field-err" role="alert" hidden={!fieldErr.code}>{fieldErr.code}</div>
      </div>
      <div className="field">
        <label htmlFor="r-password">New password</label>
        <input id="r-password" type="password" autoComplete="new-password" value={password} aria-invalid={!!fieldErr.password} onChange={(e) => { setPassword(e.target.value); setFieldErr({}); }} />
        <div className="hint muted">At least {MIN_PASSWORD} characters. A few unrelated words works well.</div>
        <div className="field-err" role="alert" hidden={!fieldErr.password}>{fieldErr.password}</div>
      </div>
      <button className="primary block" type="submit" disabled={busy || code.length !== 6 || !password} aria-busy={busy}>{busy ? "Saving…" : "Set new password"}</button>
      <p className="switch-line muted">
        <button type="button" className="linkish" onClick={() => { setSent(false); setCode(""); setError(null); }}>Use a different email</button>
      </p>
    </form>
  );
}
