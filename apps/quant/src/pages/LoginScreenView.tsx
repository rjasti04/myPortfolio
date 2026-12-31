import { useState, type FormEvent, type ReactNode } from "react";
import { Moon, RefreshCw, Sun } from "lucide-react";
import { AuthRequestError, isTwoFactorCode, loginWithPassword, verifyTwoFactor } from "@/api/auth";
import { useAuth } from "@/auth/AuthContext";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { Logo } from "@/components/ui/Logo";
import { Semaphore, TRACK_AHEAD, TRACK_LAID } from "@/components/ui/Signals";
import { InlineAlert, LoadingState } from "@/components/ui/States";
import { cn } from "@/lib/cn";
import { STEP_LABELS, type SignalState } from "@/lib/pipeline";
import { usePreferences } from "@/lib/theme";

/**
 * The page in front of Quant: one large signal beside the form. It stands at stop until you
 * sign in, waits while a second code is needed, and is all that shows when the app is out of
 * reach (ADR-035, ADR-038).
 */
export function SplitGateFrame({ signal, children }: { signal: SignalState; children: ReactNode }) {
  const { theme, toggleTheme } = usePreferences();
  const switchTheme = `Theme: ${theme}. Switch to ${theme === "dark" ? "light" : "dark"}.`;

  return (
    <div className="grid min-h-screen grid-rows-[auto_1fr] lg:grid-cols-[minmax(0,1fr)_minmax(0,1fr)] lg:grid-rows-1">
      <section
        aria-label="About Quant"
        data-quant-theme="dark"
        className="flex flex-col bg-[var(--q-bg-masthead)] text-[var(--q-text-primary)] lg:min-h-screen"
      >
        <div className="flex items-start justify-between gap-4 px-6 pt-6 lg:px-12 lg:pt-10">
          <div>
            <p className="text-xl leading-none lg:text-[4rem]">
              <Logo />
            </p>
            <p className="mt-3 max-w-[22rem] text-[var(--q-text-secondary)] max-lg:hidden">
              Test an idea, prove it, then run it on paper.
            </p>
          </div>
          <p className="q-display bg-[var(--q-plate-paper)] px-2 py-1 text-xs font-semibold whitespace-nowrap text-[var(--q-on-plate-paper)]">
            Paper trading only
          </p>
        </div>

        <div className="mt-auto max-lg:hidden">
          <Semaphore state={signal} className="ml-[34%] h-[46vh] max-h-[30rem] w-auto" />
          <div aria-hidden="true" className={TRACK_LAID} />
        </div>
        <ol className="grid grid-cols-5 px-2 pt-5 pb-5 lg:px-8 lg:pb-12">
          {Object.values(STEP_LABELS).map((label) => (
            <li key={label} className="q-display px-1 text-center text-sm font-medium lg:text-base">
              {label}
            </li>
          ))}
        </ol>
        <div aria-hidden="true" className={cn("lg:hidden", TRACK_AHEAD)} />
      </section>

      <div className="flex flex-col bg-[var(--q-bg-canvas)] px-6 py-6 lg:min-h-screen lg:px-16 lg:py-10">
        <div className="flex justify-end">
          <Button variant="ghost" size="icon" onClick={toggleTheme} title={switchTheme} aria-label={switchTheme}>
            {theme === "dark" ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
          </Button>
        </div>
        <main className="flex w-full max-w-md flex-1 flex-col justify-center py-6">{children}</main>
        <nav aria-label="Leave Quant" className="flex flex-wrap gap-x-6 gap-y-2 text-sm">
          <a href="/" className="inline-flex min-h-6 items-center font-medium underline underline-offset-4">
            Back to rjasti.com
          </a>
          <a href="/#contact" className="inline-flex min-h-6 items-center font-medium underline underline-offset-4">
            Account and 2FA
          </a>
        </nav>
      </div>
    </div>
  );
}

function GateTitle({ title, children }: { title: string; children: ReactNode }) {
  return (
    <div className="mb-6">
      <h1 className="text-2xl">{title}</h1>
      <p className="mt-2 text-[var(--q-text-secondary)]">{children}</p>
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

  if (preAuthToken) {
    return (
      <SplitGateFrame signal="wait">
        <GateTitle title="One more check">
          Enter the 6-digit code from your authenticator app, or a 10-character recovery code.
        </GateTitle>
        <form onSubmit={submitTwoFactor} noValidate className="space-y-5">
          <Field
            id="quant-login-2fa"
            label="Authenticator or recovery code"
            name="code"
            autoComplete="one-time-code"
            maxLength={16}
            required
            autoFocus
            numeric
            value={code}
            onValueChange={setCode}
          />
          {error && <InlineAlert tone="negative">{error}</InlineAlert>}
          <div className="flex gap-3">
            <Button type="submit" variant="primary" className="flex-1" loading={submitting}>
              Check the code
            </Button>
            <Button
              onClick={() => {
                setPreAuthToken(null);
                setCode("");
                setError(null);
              }}
              disabled={submitting}
            >
              Back
            </Button>
          </div>
        </form>
      </SplitGateFrame>
    );
  }

  return (
    <SplitGateFrame signal="stop">
      <GateTitle title="Sign in to Quant">Use your rjasti.com account. Quant is not open to everyone.</GateTitle>
      <form onSubmit={submitCredentials} noValidate className="space-y-5">
        <Field
          id="quant-login-id"
          label="Email or username"
          name="identifier"
          autoComplete="username"
          required
          autoFocus
          value={identifier}
          onValueChange={setIdentifier}
        />
        <Field
          id="quant-login-password"
          label="Password"
          name="password"
          type="password"
          autoComplete="current-password"
          required
          value={password}
          onValueChange={setPassword}
        />
        {error && <InlineAlert tone="negative">{error}</InlineAlert>}
        <Button type="submit" variant="primary" className="w-full" loading={submitting}>
          Sign in
        </Button>
        <a
          href="/#forgot-password"
          className="inline-flex min-h-6 items-center text-sm font-medium underline underline-offset-4"
        >
          Forgot your password?
        </a>
      </form>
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
      <SplitGateFrame signal="idle">
        <LoadingState message="Checking Quant access…" />
      </SplitGateFrame>
    );
  }

  if (gate === "unavailable") {
    return (
      <SplitGateFrame signal="stop">
        <GateTitle title="Quant is not available">This account cannot open it.</GateTitle>
        <Button className="self-start" onClick={onSignOut}>
          Sign out
        </Button>
      </SplitGateFrame>
    );
  }

  return (
    <SplitGateFrame signal="wait">
      <GateTitle title="Could not check access">The server did not answer. Try again in a moment.</GateTitle>
      <Button variant="primary" className="self-start" leftIcon={<RefreshCw className="h-4 w-4" />} onClick={onRecheck}>
        Try again
      </Button>
    </SplitGateFrame>
  );
}
