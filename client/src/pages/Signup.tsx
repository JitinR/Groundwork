import { useEffect, useRef, useState, type FormEvent } from "react";
import { Link, useLocation } from "react-router-dom";
import { useAuth } from "../auth";
import { getCountries, signup, verifyEmail, resendOtp, type CountryOption } from "../api";
import { Button, Card, Input, Select } from "../components/ui";
import { AuthShell } from "./AuthShell";
import { useToast } from "../components/Toast";

const PASSWORD_RULES = [
  { ok: false, label: "At least 8 characters" },
  { ok: false, label: "Contains a letter" },
  { ok: false, label: "Contains a number" },
];

export function Signup() {
  const { state } = useLocation();
  const { refresh } = useAuth();
  const toast = useToast();
  const [email, setEmail] = useState("");
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [country, setCountry] = useState("IN");
  const [countries, setCountries] = useState<CountryOption[]>([]);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);

  /* OTP stage */
  const [verifyOpen, setVerifyOpen] = useState(false);
  const [code, setCode] = useState("");
  const [devHint, setDevHint] = useState<string | null>(null);
  const [verifyError, setVerifyError] = useState("");
  const [verifyBusy, setVerifyBusy] = useState(false);
  const [resendBusy, setResendBusy] = useState(false);
  const [deliveryFailed, setDeliveryFailed] = useState(false);
  const [countdown, setCountdown] = useState(0);
  const emailRef = useRef("");
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    getCountries()
      .then(setCountries)
      .catch(() => setCountries([]));
  }, []);

  useEffect(() => {
    return () => {
      if (timerRef.current) window.clearInterval(timerRef.current);
    };
  }, []);

  const startCountdown = () => {
    setCountdown(30);
    if (timerRef.current) window.clearInterval(timerRef.current);
    timerRef.current = window.setInterval(() => {
      setCountdown((c) => {
        if (c <= 1) {
          if (timerRef.current) window.clearInterval(timerRef.current);
          return 0;
        }
        return c - 1;
      });
    }, 1000);
  };

  const rules = PASSWORD_RULES.map((r, i) => ({
    ...r,
    ok:
      i === 0
        ? password.length >= 8
        : i === 1
          ? /[a-zA-Z]/.test(password)
          : /[0-9]/.test(password),
  }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    if (!/^[a-zA-Z0-9_]{3,20}$/.test(username)) {
      setError("Username must be 3–20 letters, numbers or underscores");
      return;
    }
    if (password !== confirm) {
      setError("Passwords do not match");
      return;
    }
    setLoading(true);
    try {
      const res = await signup(email.trim(), password, confirm, {
        username: username.trim(),
        country,
        accountType: "individual",
      });
      if (res.needsEmailVerification) {
        emailRef.current = email.trim();
        setDevHint(res.devOtp ?? null);
        const failed = res.emailDelivered === false && !res.devOtp;
        setDeliveryFailed(failed);
        setVerifyOpen(true);
        setCode("");
        setVerifyError("");
        if (!failed) startCountdown();
        toast.push({
          title: failed ? "Email delivery unavailable" : res.devOtp ? "Local development code" : "Check your email",
          description: res.message ?? "A 6-digit verification code was sent.",
          tone: failed ? "error" : "info",
        });
        return;
      }
      await refresh({ afterSignIn: true });
      toast.push({ title: "Account created", description: "Welcome to Groundwork.", tone: "success" });
    } catch (err) {
      setError(err instanceof Error ? err.message : "Signup failed");
    } finally {
      setLoading(false);
    }
  };

  const verify = async () => {
    setVerifyBusy(true);
    setVerifyError("");
    try {
      const res = await verifyEmail(emailRef.current, code.trim());
      await refresh({ afterSignIn: true });
      toast.push({
        title: "Email verified",
        description: res.alreadyVerified ? "Account already verified." : "Welcome to Groundwork.",
        tone: "success",
      });
    } catch (err) {
      setVerifyError(err instanceof Error ? err.message : "Verification failed");
    } finally {
      setVerifyBusy(false);
    }
  };

  const resend = async () => {
    if (countdown > 0) return;
    setResendBusy(true);
    setVerifyError("");
    try {
      const res = await resendOtp(emailRef.current);
      setDevHint(res.devOtp ?? null);
      const failed = res.delivered === false && !res.devOtp;
      setDeliveryFailed(failed);
      if (failed) {
        const message = res.mailError || res.message || "We couldn't send the code. Try again or contact the studio administrator.";
        setVerifyError(message);
        toast.push({ title: "Couldn't send the code", description: message, tone: "error" });
        return;
      }
      setCode("");
      startCountdown();
      toast.push({ title: res.devOtp ? "Local development code" : "Code sent", description: res.message, tone: "info" });
    } catch (err) {
      setVerifyError(err instanceof Error ? err.message : "Could not resend");
    } finally {
      setResendBusy(false);
    }
  };

  if (verifyOpen) {
    return (
      <AuthShell stage="verify">
          <Card className="auth-card">
            <h1 className="text-2xl font-bold text-slate-100">Verify your email</h1>
            <p className="mt-1 text-sm text-slate-400">
              {deliveryFailed ? "We couldn't send a verification code to " : devHint ? "Use the local development code to verify " : "We sent a 6-digit code to "}
              <span className="text-emerald-300">{emailRef.current}</span>.
            </p>
            <form className="mt-6 space-y-4" onSubmit={event => { event.preventDefault(); if (code.length === 6 && !verifyBusy) void verify(); }}>
              <Input
                label="6-digit code"
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="000000"
                value={code}
                maxLength={6}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, "").slice(0, 6))}
                autoFocus
              />
              {devHint && (
                <p className="rounded-xl border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-300">
                  Local development only — no email was sent. Code: <span className="font-mono font-bold">{devHint}</span>
                </p>
              )}
              {deliveryFailed && (
                <p className="rounded-xl border border-rose-500/30 bg-rose-500/10 px-3 py-2 text-xs text-rose-300">
                  Email delivery is unavailable. You can retry now, or ask the studio administrator to check the email configuration.
                </p>
              )}
              {verifyError && <p role="alert" className="text-sm text-rose-400">{verifyError}</p>}
              <Button type="submit" loading={verifyBusy} className="w-full" size="lg" disabled={code.length < 6}>
                Verify & continue
              </Button>
              <div className="flex items-center justify-between text-sm">
                <span className="text-slate-500">Didn't get it?</span>
                <button
                  type="button"
                  onClick={resend}
                  disabled={resendBusy || countdown > 0}
                  className="font-semibold text-emerald-400 hover:text-emerald-300 disabled:text-slate-600"
                >
                  {countdown > 0 ? `Resend in ${countdown}s` : resendBusy ? "Sending…" : "Resend code"}
                </button>
              </div>
            </form>
          </Card>
      </AuthShell>
    );
  }

  return (
    <AuthShell stage="signup">
        <Card className="auth-card">
          <h1 className="text-2xl font-bold text-slate-100">Create your studio</h1>
          <p className="mt-1 text-sm text-slate-400">Pick a handle, then verify your email to get started.</p>
          <form onSubmit={submit} className="mt-6 space-y-4">
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
              <Input
                label="Username"
                autoComplete="username"
                placeholder="e.g. architect_jane"
                value={username}
                maxLength={20}
                onChange={(e) => setUsername(e.target.value.replace(/[^a-zA-Z0-9_]/g, ""))}
                required
              />
              <Input
                label="Email"
                type="email"
                autoComplete="email"
                placeholder="you@studio.com"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                required
              />
            </div>
            <div className="space-y-3">
              <Input
                label="Password"
                type="password"
                autoComplete="new-password"
                placeholder="••••••••"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
              <ul className="grid grid-cols-1 gap-1">
                {rules.map((r) => (
                  <li key={r.label} className={`text-xs ${r.ok ? "text-emerald-400" : "text-slate-500"}`}>
                    {r.ok ? "✓" : "○"} {r.label}
                  </li>
                ))}
              </ul>
            </div>
            <Input
              label="Confirm password"
              type="password"
              autoComplete="new-password"
              placeholder="••••••••"
              value={confirm}
              onChange={(e) => setConfirm(e.target.value)}
              required
            />

            <Select label="Country" value={country} onChange={(e) => setCountry(e.target.value)}>
              {countries.length === 0 && <option value="IN">India</option>}
              {countries.map((c) => (
                <option key={c.iso2} value={c.iso2}>
                  {c.name} ({c.symbol} {c.currency})
                </option>
              ))}
            </Select>

            <p className="text-sm text-slate-400">Business and billing details can be added in Settings after sign-in. Read <a href="/privacy.html" className="underline">how your account and local project copies are handled</a> and the <a href="/use-and-limitations.html" className="underline">output limitations</a> before creating an account.</p>
            {error && <p role="alert" className="text-sm text-rose-400">{error}</p>}
            <Button type="submit" loading={loading} className="w-full" size="lg">
              Create account
            </Button>
          </form>
          <p className="mt-6 text-center text-sm text-slate-400">
            Already registered?{" "}
            <Link to="/login" state={state} className="font-semibold text-emerald-400 hover:text-emerald-300">
              Sign in
            </Link>
          </p>
        </Card>
    </AuthShell>
  );
}
