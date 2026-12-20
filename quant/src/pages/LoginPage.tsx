import { useState, type FormEvent } from "react";
import { AlertTriangle, Lock, Moon, RefreshCw, ShieldOff, Sun } from "lucide-react";
import { AuthRequestError, isTwoFactorCode, loginWithPassword, verifyTwoFactor } from "@/api/auth";
import { useAuth } from "@/auth/AuthContext";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { InlineAlert, LoadingState } from "@/components/ui/States";
import { usePreferences } from "@/lib/theme";

function GateFrame({ children }: { children: React.ReactNode }) {
  const { theme, toggleTheme } = usePreferences();
  return (
    <div className="flex min-h-screen flex-col bg-[var(--q-bg-canvas)] text-[var(--q-text-primary)]">
      <header className="flex h-14 items-center justify-between border-b border-[var(--q-border-subtle)] bg-[var(--q-bg-surface)] px-5">
        <div className="flex items-center gap-2.5">
          <span
            className="flex h-7 w-7 items-center justify-center rounded-[var(--q-radius-sm)] bg-[var(--q-accent-fill)] font-mono text-xs font-bold text-[var(--q-on-accent)]"
            aria-hidden="true"
          >
            Q
          </span>
          <span className="text-sm font-semibold tracking-[-0.01em]">Quant</span>
          <Badge tone="warning">Paper trading only</Badge>
        </div>
        <Button
          variant="ghost"
          size="icon"
          onClick={toggleTheme}
          aria-label={`Theme: ${theme}. Switch to ${theme === "dark" ? "light" : "dark"}.`}
        >
          {theme === "dark" ? <Sun className="h-4 w-4" /> : <Moon className="h-4 w-4" />}
        </Button>
      </header>
      <main className="flex flex-1 items-center justify-center p-4">
        <div className="w-full max-w-md rounded-[var(--q-radius-lg)] border border-[var(--q-border-default)] bg-[var(--q-bg-surface)] p-6 shadow-[var(--q-shadow-md)]">
          {children}
        </div>
      </main>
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
        // The server burns the single-use pre_auth_token before checking the code,
        // so any HTTP refusal invalidates it; return to credentials for a fresh token.
        setPreAuthToken(null);
        setCode("");
        setError(`${message} Sign in again.`);
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <GateFrame>
      <div className="mb-5 space-y-1">
        <div className="inline-flex h-9 w-9 items-center justify-center rounded-[var(--q-radius-md)] bg-[var(--q-accent-soft)] text-[var(--q-accent)]">
          <Lock className="h-4 w-4" aria-hidden="true" />
        </div>
        <h1 className="pt-2 text-lg font-semibold text-[var(--q-text-primary)]">
          {preAuthToken ? "Two-factor verification" : "Sign in to Quant"}
        </h1>
        <p className="text-xs text-[var(--q-text-secondary)]">
          {preAuthToken
            ? "Enter the 6-digit code from your authenticator app or a recovery code."
            : "Restricted quantitative research and paper-trading desk."}
        </p>
      </div>

      {!preAuthToken ? (
        <form onSubmit={submitCredentials} noValidate className="space-y-4">
          <div className="space-y-1">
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
              className="h-9 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-3 text-sm text-[var(--q-text-primary)]"
            />
          </div>

          <div className="space-y-1">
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
              className="h-9 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-3 text-sm text-[var(--q-text-primary)]"
            />
          </div>

          {error && <InlineAlert tone="negative">{error}</InlineAlert>}

          <Button type="submit" variant="primary" className="w-full" loading={submitting}>
            Sign in
          </Button>
        </form>
      ) : (
        <form onSubmit={submitTwoFactor} noValidate className="space-y-4">
          <div className="space-y-1">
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
              className="q-num h-9 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-3 text-sm text-[var(--q-text-primary)]"
            />
          </div>

          {error && <InlineAlert tone="negative">{error}</InlineAlert>}

          <div className="flex items-center gap-2">
            <Button
              variant="outline"
              onClick={() => {
                setPreAuthToken(null);
                setCode("");
                setError(null);
              }}
              disabled={submitting}
            >
              Back
            </Button>
            <Button type="submit" variant="primary" className="flex-1" loading={submitting}>
              Verify &amp; enter
            </Button>
          </div>
        </form>
      )}

      <div className="mt-5 flex items-center justify-between border-t border-[var(--q-border-subtle)] pt-4 text-xs text-[var(--q-text-muted)]">
        <a href="/" className="text-[var(--q-accent)] hover:underline">
          ← Back to portfolio
        </a>
        <a href="/" className="hover:text-[var(--q-text-secondary)] hover:underline">
          Password reset / 2FA setup
        </a>
      </div>
    </GateFrame>
  );
}

export function AccessGate({ children }: { children: React.ReactNode }) {
  const { gate, recheckGate, signOut } = useAuth();

  if (gate === "loading") {
    return (
      <GateFrame>
        <LoadingState message="Checking Quant access…" />
      </GateFrame>
    );
  }

  if (gate === "signin") {
    return <LoginScreen />;
  }

  if (gate === "unavailable") {
    return (
      <GateFrame>
        <div className="space-y-4 text-center">
          <div className="mx-auto inline-flex h-10 w-10 items-center justify-center rounded-[var(--q-radius-md)] bg-[var(--q-bg-subtle)] text-[var(--q-text-secondary)]">
            <ShieldOff className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="space-y-1">
            <h1 className="text-lg font-semibold text-[var(--q-text-primary)]">
              Quant is not available
            </h1>
            <p className="text-xs text-[var(--q-text-secondary)]">
              This research console is not available to this account.
            </p>
          </div>
          <div className="flex items-center justify-center gap-2 pt-2">
            <Button variant="outline" onClick={() => void signOut()}>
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
      </GateFrame>
    );
  }

  if (gate === "error") {
    return (
      <GateFrame>
        <div className="space-y-4 text-center">
          <div className="mx-auto inline-flex h-10 w-10 items-center justify-center rounded-[var(--q-radius-md)] bg-[var(--q-negative-soft)] text-[var(--q-negative)]">
            <AlertTriangle className="h-5 w-5" aria-hidden="true" />
          </div>
          <div className="space-y-1">
            <h1 className="text-lg font-semibold text-[var(--q-text-primary)]">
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
              onClick={() => void recheckGate()}
            >
              Try again
            </Button>
          </div>
        </div>
      </GateFrame>
    );
  }

  return <>{children}</>;
}
