import { useState, type FormEvent, type ReactNode } from "react";
import { AlertTriangle, ArrowLeft, ArrowRight, KeyRound, Lock, Moon, RefreshCw, ShieldOff, Sun } from "lucide-react";
import { AuthRequestError, isTwoFactorCode, loginWithPassword, verifyTwoFactor } from "@/api/auth";
import { useAuth } from "@/auth/AuthContext";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { InlineAlert, LoadingState } from "@/components/ui/States";
import { usePreferences } from "@/lib/theme";

const HERO_IMAGE_SRC = "/quant/images/quant-hero-bg.jpg";

/**
 * Headerless 50–50 Chartroom split-screen gate for unauthenticated sign-in
 * and stealth unavailable/error states (ADR-035, ADR-038).
 */
export function SplitGateFrame({ children }: { children: ReactNode }) {
  const { theme, toggleTheme } = usePreferences();

  return (
    <div className="grid min-h-screen bg-[var(--q-bg-surface)] text-[var(--q-text-primary)] lg:grid-cols-2">
      {/* Left 50%: Chartroom Midnight Bridge Showcase */}
      <section
        aria-label="Quant institutional desk showcase"
        className="relative flex flex-col justify-between overflow-hidden bg-[#0c1424] px-6 py-10 text-[#f8fafc] sm:px-10 lg:min-h-screen lg:px-14 lg:py-12"
      >
        {/* Self-hosted local background artwork (ADR-016 'self') */}
        <img
          src={HERO_IMAGE_SRC}
          alt=""
          aria-hidden="true"
          className="pointer-events-none select-none absolute inset-0 h-full w-full object-cover opacity-35"
        />
        {/* High-contrast midnight vignette preserving WCAG AA legibility */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-gradient-to-b from-[#0c1424]/88 via-[#0c1424]/78 to-[#0c1424]/95"
        />

        {/* Top coordinate rule */}
        <div className="relative z-10 flex items-center justify-between text-[11px] text-[#8e9eb2]">
          <span className="q-num uppercase tracking-[0.14em]">RJASTI.COM // QUANT</span>
          <span className="q-num uppercase tracking-[0.12em] text-[#f5c542]">SIMULATED DESK</span>
        </div>

        {/* Centered Chartroom Emblem & Pipeline Thesis */}
        <div className="relative z-10 mx-auto my-8 flex max-w-md flex-col items-center text-center lg:my-0">
          <div
            aria-hidden="true"
            className="mb-5 flex h-16 w-16 items-center justify-center rounded-xl border border-[#25344e] bg-[#162033]/95 shadow-[0_14px_38px_rgba(4,9,18,0.72)]"
          >
            <svg viewBox="0 0 40 40" className="h-9 w-9" fill="none">
              <path
                d="M5 28L13 20L20 24L27 14L35 10"
                stroke="#1d8cf8"
                strokeWidth="2.2"
                strokeLinecap="round"
                strokeLinejoin="round"
              />
              <rect x="3" y="26" width="4" height="4" rx="1" fill="#22d38e" />
              <rect x="11" y="18" width="4" height="4" rx="1" fill="#22d38e" />
              <polygon points="20,20.5 23.5,24 20,27.5 16.5,24" fill="#f5c542" />
              <polygon points="27,10.5 30.5,16.5 23.5,16.5" fill="#ff5000" />
              <circle cx="35" cy="10" r="2.6" fill="#4da6ff" />
            </svg>
          </div>

          <p className="q-display text-3xl font-bold tracking-[0.22em] text-[#f8fafc] sm:text-4xl">QUANT</p>
          <p className="q-num mt-1.5 text-[11px] font-semibold uppercase tracking-[0.22em] text-[#8e9eb2]">
            Chartroom · Research &amp; Paper Desk
          </p>

          {/* Visual 5-Point Waypoint Rail preview */}
          <div
            aria-hidden="true"
            className="mt-5 flex items-center gap-2 rounded-[var(--q-radius-md)] border border-[#25344e] bg-[#162033]/85 px-4 py-2 text-[10px] font-semibold tracking-[0.08em] text-[#b6c4d6]"
          >
            <span className="q-num text-[#22d38e]">■ DEF</span>
            <span className="text-[#374c70]">—</span>
            <span className="q-num text-[#22d38e]">■ PRG</span>
            <span className="text-[#374c70]">—</span>
            <span className="q-num text-[#22d38e]">■ TST</span>
            <span className="text-[#374c70]">—</span>
            <span className="q-num text-[#f5c542]">◈ CAP</span>
            <span className="text-[#374c70]">—</span>
            <span className="q-num text-[#8e9eb2]">○ RUN</span>
          </div>

          <p className="mt-5 text-xs leading-relaxed text-[#b6c4d6] sm:text-sm">
            Pre-registered hypotheses, point-in-time backtesting, multi-trial statistical gates, and disciplined
            simulated paper execution.
          </p>

          <div className="mt-5">
            <Badge
              tone="warning"
              className="border-[#f5c542]/45 bg-[#f5c542]/15 font-semibold uppercase tracking-[0.05em] text-[#f5c542]"
            >
              Paper trading only
            </Badge>
          </div>
        </div>

        {/* Pinned Left Footer */}
        <div className="relative z-10 flex flex-wrap items-center justify-between gap-2 border-t border-[#25344e] pt-4 text-[11px] text-[#8e9eb2]">
          <span>Sharadar Point-in-Time Lake</span>
          <span>Alpaca Paper Only · Zero Live Orders</span>
        </div>
      </section>

      {/* Right 50%: Clean Chartroom Auth & Gate Surface */}
      <div className="relative flex flex-col justify-between overflow-hidden bg-[var(--q-bg-surface)] px-6 py-8 sm:px-12 lg:min-h-screen lg:px-16 lg:py-10">
        {/* Corner Theme Control (headerless gate — no <header> tag) */}
        <div className="relative z-10 flex justify-end">
          <Button
            variant="outline"
            size="icon"
            onClick={toggleTheme}
            title={`Theme: ${theme}. Switch to ${theme === "dark" ? "light" : "dark"}.`}
            aria-label={`Theme: ${theme}. Switch to ${theme === "dark" ? "light" : "dark"}.`}
          >
            {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
          </Button>
        </div>

        {/* Centered Right-Pane Form / Gate Status */}
        <main className="relative z-10 mx-auto flex w-full max-w-md flex-1 flex-col justify-center py-6">
          {children}
        </main>

        {/* Right-Pane Footer */}
        <div className="relative z-10 border-t border-[var(--q-border-subtle)] pt-4 text-center text-[11px] text-[var(--q-text-muted)]">
          Authenticated SSO session shared with rjasti.com
        </div>
      </div>
    </div>
  );
}

export function LoginScreen() {
  const { recheckGate } = useAuth();
  const [identifier, setIdentifier] = useState("");
  const [password, setPassword] = useState("");
  const [preAuthToken, setPreAuthToken] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const submitCredentials = async (event: FormEvent) => {
    event.preventDefault();
    if (!identifier.trim() || !password) {
      setError("Enter your email or username and password.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const res = await loginWithPassword(identifier, password);
      if (res.requires_2fa && res.pre_auth_token) {
        setPreAuthToken(res.pre_auth_token);
        setPassword("");
        setSubmitting(false);
        return;
      }
      setPassword("");
      await recheckGate();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not sign in.");
    } finally {
      setSubmitting(false);
    }
  };

  const submitTwoFactor = async (event: FormEvent) => {
    event.preventDefault();
    if (!preAuthToken) return;
    if (!isTwoFactorCode(code)) {
      setError("Enter a 6-digit authenticator code or 10-character recovery code.");
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await verifyTwoFactor(preAuthToken, code);
      setCode("");
      setPreAuthToken(null);
      await recheckGate();
    } catch (err) {
      const message = err instanceof Error ? err.message : "Verification code was not accepted.";
      if (err instanceof AuthRequestError && err.isNetworkError) {
        setError(message);
      } else {
        setPreAuthToken(null);
        setCode("");
        setError(`${message} Sign in again.`);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <SplitGateFrame>
      <div className="space-y-6">
        <div className="space-y-1.5">
          <div className="inline-flex h-10 w-10 items-center justify-center rounded-[var(--q-radius-md)] border border-[var(--q-accent-border)] bg-[var(--q-accent-soft)] text-[var(--q-accent)]">
            <Lock className="h-4 w-4" aria-hidden="true" />
          </div>
          <h1 className="q-display pt-2 text-2xl font-bold text-[var(--q-text-primary)]">
            {preAuthToken ? "Two-factor verification" : "Sign in to Quant"}
          </h1>
          <p className="text-xs text-[var(--q-text-secondary)]">
            {preAuthToken
              ? "Enter the 6-digit code from your authenticator app or a 10-character recovery code."
              : "Restricted quantitative research and simulated paper-trading workspace."}
          </p>
        </div>

        {!preAuthToken ? (
          <form onSubmit={submitCredentials} noValidate className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="quant-login-id" className="block text-xs font-medium text-[var(--q-text-secondary)]">
                Email or username
              </label>
              <input
                id="quant-login-id"
                name="identifier"
                type="text"
                autoComplete="username"
                required
                autoFocus
                value={identifier}
                onChange={(e) => setIdentifier(e.target.value)}
                placeholder="owner@rjasti.com"
                className="h-10 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-3 text-sm text-[var(--q-text-primary)] placeholder:text-[var(--q-text-muted)]"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor="quant-login-password"
                className="block text-xs font-medium text-[var(--q-text-secondary)]"
              >
                Password
              </label>
              <input
                id="quant-login-password"
                name="password"
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="h-10 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-3 text-sm text-[var(--q-text-primary)]"
              />
            </div>

            {error && <InlineAlert tone="negative">{error}</InlineAlert>}

            <Button type="submit" variant="primary" className="h-10 w-full" loading={submitting}>
              <span>Sign in</span>
              <ArrowRight className="h-4 w-4" aria-hidden="true" />
            </Button>
          </form>
        ) : (
          <form onSubmit={submitTwoFactor} noValidate className="space-y-4">
            <div className="space-y-1.5">
              <label htmlFor="quant-login-2fa" className="block text-xs font-medium text-[var(--q-text-secondary)]">
                Authenticator or recovery code
              </label>
              <input
                id="quant-login-2fa"
                name="code"
                type="text"
                autoComplete="one-time-code"
                maxLength={16}
                required
                autoFocus
                value={code}
                onChange={(e) => setCode(e.target.value)}
                placeholder="6-digit TOTP or recovery code"
                className="q-num h-10 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-3 text-sm text-[var(--q-text-primary)] placeholder:text-[var(--q-text-muted)]"
              />
            </div>

            {error && <InlineAlert tone="negative">{error}</InlineAlert>}

            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                className="h-10"
                onClick={() => {
                  setPreAuthToken(null);
                  setCode("");
                  setError(null);
                }}
                disabled={submitting}
              >
                Back
              </Button>
              <Button type="submit" variant="primary" className="h-10 flex-1" loading={submitting}>
                Verify &amp; enter
              </Button>
            </div>
          </form>
        )}

        {/* Navigation & Account Tiles */}
        <div className="space-y-2 border-t border-[var(--q-border-subtle)] pt-5">
          <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--q-text-muted)]">
            Navigation &amp; Account
          </p>
          <div className="grid gap-2.5 sm:grid-cols-2">
            <a
              href="/"
              className="flex items-center justify-between gap-2 rounded-[var(--q-radius-md)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-3.5 py-2.5 text-xs font-medium text-[var(--q-text-primary)] transition-colors hover:border-[var(--q-accent-border)] hover:bg-[var(--q-bg-subtle)]"
            >
              <span className="flex items-center gap-2">
                <ArrowLeft className="h-3.5 w-3.5 text-[var(--q-accent)]" aria-hidden="true" />
                <span>Back to portfolio</span>
              </span>
            </a>
            <a
              href="/#contact"
              className="flex items-center justify-between gap-2 rounded-[var(--q-radius-md)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-3.5 py-2.5 text-xs font-medium text-[var(--q-text-primary)] transition-colors hover:border-[var(--q-accent-border)] hover:bg-[var(--q-bg-subtle)]"
            >
              <span>Account &amp; 2FA</span>
              <KeyRound className="h-3.5 w-3.5 text-[var(--q-text-muted)]" aria-hidden="true" />
            </a>
          </div>
        </div>
      </div>
    </SplitGateFrame>
  );
}

export function GateStatusScreen({
  gate,
  onRecheck,
  onSignOut,
}: {
  gate: "loading" | "unavailable" | "error";
  onRecheck: () => void;
  onSignOut: () => void;
}) {
  if (gate === "loading") {
    return (
      <SplitGateFrame>
        <LoadingState message="Checking Quant access…" />
      </SplitGateFrame>
    );
  }

  if (gate === "unavailable") {
    return (
      <SplitGateFrame>
        <div className="space-y-4 text-center">
          <div className="mx-auto inline-flex h-11 w-11 items-center justify-center rounded-[var(--q-radius-md)] border border-[var(--q-border-default)] bg-[var(--q-bg-subtle)] text-[var(--q-text-secondary)]">
            <ShieldOff className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="space-y-1">
            <h1 className="q-display text-xl font-bold text-[var(--q-text-primary)]">Quant is not available</h1>
            <p className="text-xs text-[var(--q-text-secondary)]">
              This research console is not available to this account.
            </p>
          </div>
          <div className="flex items-center justify-center gap-2 pt-2">
            <Button variant="outline" onClick={onSignOut}>
              Sign out
            </Button>
            <a
              href="/"
              className="inline-flex h-9 items-center justify-center rounded-[var(--q-radius-sm)] bg-[var(--q-accent-fill)] px-3.5 text-sm font-medium text-[var(--q-on-accent)] hover:bg-[var(--q-accent-fill-hover)]"
            >
              Back to portfolio
            </a>
          </div>
        </div>
      </SplitGateFrame>
    );
  }

  return (
    <SplitGateFrame>
      <div className="space-y-4 text-center">
        <div className="mx-auto inline-flex h-11 w-11 items-center justify-center rounded-[var(--q-radius-md)] border border-[var(--q-negative-border)] bg-[var(--q-negative-soft)] text-[var(--q-negative)]">
          <AlertTriangle className="h-5 w-5" aria-hidden="true" />
        </div>
        <div className="space-y-1">
          <h1 className="q-display text-xl font-bold text-[var(--q-text-primary)]">Could not check access</h1>
          <p className="text-xs text-[var(--q-text-secondary)]">Could not reach the server. Try again in a moment.</p>
        </div>
        <div className="flex justify-center pt-2">
          <Button variant="primary" leftIcon={<RefreshCw className="h-4 w-4" />} onClick={onRecheck}>
            Try again
          </Button>
        </div>
      </div>
    </SplitGateFrame>
  );
}
