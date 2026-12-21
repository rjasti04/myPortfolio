import { useState, type FormEvent, type ReactNode } from "react";
import {
  AlertTriangle,
  ArrowLeft,
  ArrowRight,
  KeyRound,
  Lock,
  Moon,
  RefreshCw,
  ShieldOff,
  Sun,
} from "lucide-react";
import { AuthRequestError, isTwoFactorCode, loginWithPassword, verifyTwoFactor } from "@/api/auth";
import { useAuth } from "@/auth/AuthContext";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { InlineAlert, LoadingState } from "@/components/ui/States";
import { usePreferences } from "@/lib/theme";

const HERO_IMAGE_SRC = "/quant/images/quant-hero-bg.jpg";

/**
 * Headerless 50–50 institutional split-screen frame for unauthenticated login
 * and access-gate states (R1).
 */
export function SplitGateFrame({ children }: { children: ReactNode }) {
  const { theme, toggleTheme } = usePreferences();

  return (
    <div className="min-h-screen grid lg:grid-cols-2 bg-[var(--q-bg-surface)] text-[var(--q-text-primary)]">
      {/* Left 50%: Dark Institutional Showcase with Self-Hosted Quantitative Trading Imagery */}
      <section
        aria-label="Quant institutional desk showcase"
        className="relative flex flex-col justify-between overflow-hidden bg-[#070b14] px-6 py-10 text-[#f1f5f9] sm:px-10 lg:min-h-screen lg:px-14 lg:py-12"
      >
        {/* Self-hosted local trading/finance background artwork (ADR-016 'self') */}
        <img
          src={HERO_IMAGE_SRC}
          alt=""
          aria-hidden="true"
          className="pointer-events-none select-none absolute inset-0 h-full w-full object-cover opacity-50"
        />
        {/* High-contrast dark vignette overlay ensuring WCAG AA legibility over imagery */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 bg-gradient-to-b from-[#070b14]/80 via-[#070b14]/68 to-[#070b14]/92"
        />

        {/* Subtle top spacer for balanced vertical centering like the reference split layout */}
        <div className="relative z-10 hidden lg:block" aria-hidden="true" />

        {/* Centered Institutional Emblem & Wordmark */}
        <div className="relative z-10 mx-auto flex max-w-md flex-col items-center text-center">
          <div
            aria-hidden="true"
            className="mb-5 flex h-16 w-16 items-center justify-center rounded-2xl border border-[#38bdf8]/35 bg-[#0f1624]/90 shadow-[0_12px_36px_rgba(2,6,16,0.7)]"
          >
            <svg viewBox="0 0 40 40" className="h-9 w-9 text-[#38bdf8]" fill="none">
              <rect x="6" y="21" width="4" height="10" rx="1" fill="#34d399" opacity="0.85" />
              <line x1="8" y1="17" x2="8" y2="34" stroke="#34d399" strokeWidth="1.5" />
              <rect x="14" y="14" width="4" height="13" rx="1" fill="#38bdf8" />
              <line x1="16" y1="10" x2="16" y2="30" stroke="#38bdf8" strokeWidth="1.5" />
              <rect x="22" y="17" width="4" height="9" rx="1" fill="#fb7185" opacity="0.85" />
              <line x1="24" y1="13" x2="24" y2="29" stroke="#fb7185" strokeWidth="1.5" />
              <rect x="30" y="9" width="4" height="15" rx="1" fill="#34d399" />
              <line x1="32" y1="6" x2="32" y2="27" stroke="#34d399" strokeWidth="1.5" />
              <path
                d="M5 29 C 13 26, 20 18, 35 11"
                stroke="#f8fafc"
                strokeWidth="1.75"
                strokeLinecap="round"
              />
            </svg>
          </div>

          <p className="font-mono text-3xl font-bold tracking-[0.26em] text-white sm:text-4xl">
            QUANT
          </p>
          <p className="mt-1.5 text-[11px] font-semibold uppercase tracking-[0.22em] text-[#b0bfd4]">
            Research &amp; Paper-Trading Desk
          </p>

          <div className="my-5 h-px w-16 bg-[#38bdf8]/40" aria-hidden="true" />

          <p className="text-xs leading-relaxed tracking-[0.04em] text-[#cbd5e1] sm:text-sm">
            Point-in-time validation, multi-trial statistical gates, and disciplined risk controls.
          </p>

          <div className="mt-5">
            <Badge tone="warning" className="font-semibold">
              Paper trading only
            </Badge>
          </div>
        </div>

        {/* Pinned Left Footer */}
        <div className="relative z-10 mt-8 text-center text-[11px] tracking-[0.03em] text-[#94a3b8] lg:mt-0">
          <p>rjasti.com · Simulated Paper Execution Only</p>
          <p className="mt-0.5 text-[#8496af]">Sharadar Point-in-Time Lake · Zero Live Orders</p>
        </div>
      </section>

      {/* Right 50%: Clean Authentication & Gate Surface with Decorative Market Line-Art */}
      <div className="relative flex flex-col justify-between overflow-hidden bg-[var(--q-bg-surface)] px-6 py-8 sm:px-12 lg:min-h-screen lg:px-16 lg:py-10">
        {/* Top-left seam decorative market candlestick & yield-curve sketch (echoing split reference) */}
        <svg
          aria-hidden="true"
          viewBox="0 0 180 220"
          fill="none"
          className="pointer-events-none absolute -left-3 top-4 h-44 w-36 text-[var(--q-text-muted)] opacity-15"
        >
          <path
            d="M4 190 C 38 165, 62 128, 96 112 C 122 100, 144 64, 172 24"
            stroke="currentColor"
            strokeWidth="1.5"
          />
          <path
            d="M4 206 C 48 184, 78 156, 118 136 C 142 124, 158 96, 176 62"
            stroke="currentColor"
            strokeWidth="1"
            strokeDasharray="4 4"
          />
          <line x1="28" y1="138" x2="28" y2="184" stroke="currentColor" strokeWidth="1.2" />
          <rect x="23" y="150" width="10" height="22" rx="1.5" stroke="currentColor" strokeWidth="1.2" />
          <line x1="56" y1="114" x2="56" y2="164" stroke="currentColor" strokeWidth="1.2" />
          <rect x="51" y="126" width="10" height="24" rx="1.5" fill="currentColor" fillOpacity="0.18" stroke="currentColor" strokeWidth="1.2" />
          <line x1="84" y1="96" x2="84" y2="144" stroke="currentColor" strokeWidth="1.2" />
          <rect x="79" y="108" width="10" height="18" rx="1.5" stroke="currentColor" strokeWidth="1.2" />
          <line x1="112" y1="72" x2="112" y2="124" stroke="currentColor" strokeWidth="1.2" />
          <rect x="107" y="82" width="10" height="26" rx="1.5" fill="currentColor" fillOpacity="0.18" stroke="currentColor" strokeWidth="1.2" />
        </svg>

        {/* Bottom-right corner decorative order-book depth & volatility contour motif */}
        <svg
          aria-hidden="true"
          viewBox="0 0 220 180"
          fill="none"
          className="pointer-events-none absolute -bottom-4 -right-4 h-44 w-52 text-[var(--q-text-muted)] opacity-15"
        >
          <path
            d="M16 168 L16 132 L48 132 L48 106 L86 106 L86 78 L128 78 L128 48 L172 48 L172 20 L212 20"
            stroke="currentColor"
            strokeWidth="1.5"
          />
          <path
            d="M32 174 C 76 154, 126 124, 214 56"
            stroke="currentColor"
            strokeWidth="1"
            strokeDasharray="3 4"
          />
          <circle cx="86" cy="106" r="3" fill="currentColor" />
          <circle cx="128" cy="78" r="3" fill="currentColor" />
          <circle cx="172" cy="48" r="3" fill="currentColor" />
        </svg>

        {/* Floating Corner Theme Control (no <header> bar) */}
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

        {/* Right-Pane Subtle Spacer */}
        <div className="relative z-10 text-center text-[11px] text-[var(--q-text-muted)]">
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
          <h1 className="pt-2 text-2xl font-semibold tracking-[-0.02em] text-[var(--q-text-primary)]">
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
              <label
                htmlFor="quant-login-id"
                className="block text-xs font-medium text-[var(--q-text-secondary)]"
              >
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
              <label
                htmlFor="quant-login-2fa"
                className="block text-xs font-medium text-[var(--q-text-secondary)]"
              >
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
              <Button
                type="submit"
                variant="primary"
                className="h-10 flex-1"
                loading={submitting}
              >
                Verify &amp; enter
              </Button>
            </div>
          </form>
        )}

        {/* Quick Navigation Action Tiles (inspired by split-screen reference cards) */}
        <div className="space-y-2 border-t border-[var(--q-border-subtle)] pt-5">
          <p className="text-[11px] font-semibold uppercase tracking-[0.06em] text-[var(--q-text-muted)]">
            Navigation &amp; Account
          </p>
          <div className="grid gap-2.5 sm:grid-cols-2">
            <a
              href="/"
              className="flex items-center justify-between gap-2 rounded-[var(--q-radius-md)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] px-3.5 py-2.5 text-xs font-medium text-[var(--q-text-primary)] transition-colors hover:border-[var(--q-border-strong)] hover:bg-[var(--q-bg-subtle)]"
            >
              <span className="flex items-center gap-2">
                <ArrowLeft className="h-3.5 w-3.5 text-[var(--q-accent)]" aria-hidden="true" />
                <span>Back to portfolio</span>
              </span>
            </a>
            <a
              href="/#contact"
              className="flex items-center justify-between gap-2 rounded-[var(--q-radius-md)] border border-[var(--q-border-subtle)] bg-[var(--q-bg-inset)] px-3.5 py-2.5 text-xs font-medium text-[var(--q-text-primary)] transition-colors hover:border-[var(--q-border-strong)] hover:bg-[var(--q-bg-subtle)]"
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
          <div className="mx-auto inline-flex h-11 w-11 items-center justify-center rounded-[var(--q-radius-md)] bg-[var(--q-bg-subtle)] text-[var(--q-text-secondary)]">
            <ShieldOff className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="space-y-1">
            <h1 className="text-xl font-semibold text-[var(--q-text-primary)]">
              Quant is not available
            </h1>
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
        <div className="mx-auto inline-flex h-11 w-11 items-center justify-center rounded-[var(--q-radius-md)] bg-[var(--q-negative-soft)] text-[var(--q-negative)]">
          <AlertTriangle className="h-5 w-5" aria-hidden="true" />
        </div>
        <div className="space-y-1">
          <h1 className="text-xl font-semibold text-[var(--q-text-primary)]">
            Could not check access
          </h1>
          <p className="text-xs text-[var(--q-text-secondary)]">
            Could not reach the server. Try again in a moment.
          </p>
        </div>
        <div className="flex justify-center pt-2">
          <Button
            variant="primary"
            leftIcon={<RefreshCw className="h-4 w-4" />}
            onClick={onRecheck}
          >
            Try again
          </Button>
        </div>
      </div>
    </SplitGateFrame>
  );
}
