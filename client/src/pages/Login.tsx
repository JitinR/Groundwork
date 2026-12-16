import { useState, type FormEvent } from "react";
import { Link, useLocation, useNavigate } from "react-router-dom";
import { useAuth } from "../auth";
import { login, loginWithOtp, requestOtpLogin } from "../api";
import { Button, Card, Input } from "../components/ui";
import { AuthShell } from "./AuthShell";
import { useToast } from "../components/Toast";

type LoginMode = "password" | "otp";

export function Login() {
  const navigate = useNavigate();
  const { state } = useLocation();
  const { refresh } = useAuth();
  const toast = useToast();
  const [mode, setMode] = useState<LoginMode>("password");
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [otpRequested, setOtpRequested] = useState(false);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(false);
  const [sendingCode, setSendingCode] = useState(false);
  const [organizationId, setOrganizationId] = useState("");

  const finishLogin = async (needsTwoFactor?: boolean) => {
    if (needsTwoFactor) {
      navigate("/verify-2fa", { replace: true, state });
      return;
    }
    await refresh({ afterSignIn: true });
  };

  const submitPassword = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const res = await login(identifier.trim(), password);
      await finishLogin(res.needsTwoFactor);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Login failed");
      toast.push({ title: "Sign in failed", description: err instanceof Error ? err.message : undefined, tone: "error" });
    } finally {
      setLoading(false);
    }
  };

  const sendCode = async () => {
    if (!identifier.trim()) {
      setError("Enter your email or username first");
      return;
    }
    setError("");
    setSendingCode(true);
    try {
      const res = await requestOtpLogin(identifier.trim());
      const failed = res.delivered === false && !res.devOtp;
      if (failed) {
        const message = `${res.mailError || res.message || "We couldn't send the code."} You can use the Password option to sign in, or contact the studio administrator.`;
        setError(message);
        toast.push({ title: "Couldn't send the code", description: message, tone: "error" });
        return;
      }
      setOtpRequested(true);
      setCode("");
      toast.push({
        title: res.devOtp ? "Local development code" : "Code sent",
        description: res.devOtp
          ? `Development code: ${res.devOtp}`
          : res.message || "Check your inbox for a 6-digit login code.",
        tone: res.devOtp ? "info" : "success",
      });
      if (!res.devOtp) {
        setTimeout(() => toast.push({ title: "Still haven't got it?", description: "Check your spam folder — or use your password to sign in.", tone: "info" }), 1200);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not send the code");
    } finally {
      setSendingCode(false);
    }
  };

  const submitOtp = async (e: FormEvent) => {
    e.preventDefault();
    setError("");
    setLoading(true);
    try {
      const res = await loginWithOtp(identifier.trim(), code.trim().replace(/\D/g, ""));
      await finishLogin(res.needsTwoFactor);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not sign in");
      toast.push({ title: "Sign in failed", description: err instanceof Error ? err.message : undefined, tone: "error" });
    } finally {
      setLoading(false);
    }
  };

  const resetOtp = () => {
    setOtpRequested(false);
    setCode("");
    setError("");
  };

  const switchMode = (next: LoginMode) => {
    setMode(next);
    setError("");
    if (next === "otp") resetOtp();
  };

  return (
    <AuthShell>
        <Card className="auth-card">
          <h1 className="text-2xl font-bold text-slate-100">Welcome back</h1>
          <p className="mt-1 text-sm text-slate-400">Sign in to open the studio, including sample plans and browser drawings.</p>

          <p className="my-3 text-sm text-slate-300">New to Groundwork? <Link to="/signup" state={state} className="font-semibold text-emerald-400 underline">Create an account</Link> and verify your email before using an email code.</p>
          <div className="public-auth-mode" role="group" aria-label="Sign-in method">
            <button
              type="button"
              onClick={() => switchMode("password")}
              aria-pressed={mode === "password"}
            >
              Password
            </button>
            <button
              type="button"
              onClick={() => switchMode("otp")}
              aria-pressed={mode === "otp"}
            >
              Email code
            </button>
          </div>

          {mode === "password" && (
            <form onSubmit={submitPassword} className="mt-6 space-y-4">
              <Input
                label="Email or username"
                type="text"
                autoComplete="username"
                placeholder="you@studio.com or username"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                required
              />
              <Input
                label="Password"
                type="password"
                autoComplete="current-password"
                placeholder="••••••••"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                required
              />
              {error && <p role="alert" className="text-sm text-rose-400">{error}</p>}
              <Button type="submit" loading={loading} className="w-full" size="lg">
                Sign in
              </Button>
              <p className="text-center text-xs text-slate-500">Sign in with your email or username.</p>
            </form>
          )}

          {mode === "otp" && !otpRequested && (
            <form
              className="mt-6 space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                void sendCode();
              }}
            >
              <Input
                label="Email or username"
                type="text"
                autoComplete="username"
                placeholder="you@studio.com or username"
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                required
              />
              {error && <p role="alert" className="text-sm text-rose-400">{error}</p>}
              <Button type="submit" loading={sendingCode} className="w-full" size="lg">
                Send me a code
              </Button>
              <p className="text-center text-xs text-slate-500">
                Use the same address you verified at signup. Enter the six-digit code here.
              </p>
            </form>
          )}

          {mode === "otp" && otpRequested && (
            <form onSubmit={submitOtp} className="mt-6 space-y-4">
              <div className="public-auth-identity">
                <Input
                  label="Email or username"
                  type="text"
                  value={identifier}
                  onChange={(e) => setIdentifier(e.target.value)}
                  className="max-w-xs"
                />
                <button
                  type="button"
                  onClick={resetOtp}
                  className="mt-6 text-sm font-medium text-slate-400 hover:text-slate-200"
                >
                  Change
                </button>
              </div>
              <Input
                label="6-digit code"
                autoFocus
                inputMode="numeric"
                autoComplete="one-time-code"
                placeholder="000000"
                maxLength={6}
                value={code}
                onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
                required
              />
              {error && <p role="alert" className="text-sm text-rose-400">{error}</p>}
              <Button type="submit" loading={loading} className="w-full" size="lg">
                Sign in with code
              </Button>
              <div className="text-center text-sm text-slate-400">
                Didn't get it?{" "}
                <button type="button" onClick={() => void sendCode()} disabled={sendingCode} className="font-semibold text-emerald-400 hover:text-emerald-300 disabled:opacity-50">
                  Resend code
                </button>
              </div>
            </form>
          )}

          <details className="mt-6 space-y-3 border-t border-slate-700 pt-4">
            <summary className="cursor-pointer text-sm text-slate-300">Organization sign-in</summary>
            <Input label="Organization ID" value={organizationId} maxLength={120} onChange={event => setOrganizationId(event.target.value)} />
            <Button type="button" variant="secondary" disabled={!organizationId.trim() || loading} onClick={() => window.location.assign(`/api/sso/${encodeURIComponent(organizationId.trim())}/start`)}>Continue with organization SSO</Button>
            <p className="text-xs text-slate-400">Use the ID supplied by your administrator. Link your existing account from Organizations before your first SSO sign-in.</p>
          </details>
          {mode === "otp" && otpRequested && <p className="mt-4 text-sm text-slate-300">
            No message? Check spam and confirm this email is registered. For a first visit, <Link to="/signup" state={state} className="underline">sign up here</Link>.
          </p>}
        </Card>
    </AuthShell>
  );
}
