import { useState, type FormEvent, type ReactNode } from "react";
import { Moon, RefreshCw, Sun } from "lucide-react";
import { AuthRequestError, isTwoFactorCode, loginWithPassword, verifyTwoFactor } from "@/api/auth";
import { useAuth, type GateState } from "@/auth/AuthContext";
import { Button } from "@/components/ui/Button";
import { Field } from "@/components/ui/Field";
import { Logo } from "@/components/ui/Logo";
import { Semaphore } from "@/components/ui/Signals";
import { InlineAlert, LoadingState } from "@/components/ui/States";
import { cn } from "@/lib/cn";
import { STEP_IDS, STEP_LABELS, type SignalState, type StepId } from "@/lib/pipeline";
import { usePreferences } from "@/lib/theme";

/** What each step asks of you, in the words of the board. */
const STEP_NOTES: Record<StepId, string> = {
  config: "Pick the markets and the rules.",
  prereg: "Say what you expect before you test.",
  research: "See how it would have done on past data.",
  limits: "Cap what it may put at risk.",
  lifecycle: "Watch it in shadow, then run it on paper.",
};

const NOTE_COLOUR: Record<SignalState, string> = {
  clear: "text-[var(--q-positive)]",
  wait: "text-[var(--q-warning)]",
  stop: "text-[var(--q-negative)]",
  idle: "text-[var(--q-text-secondary)]",
};

/** One stop on the board. Where the reader stands is lit; what lies ahead is not. */
function Stop({ name, note, signal, isHere }: { name: string; note: string; signal: SignalState; isHere?: boolean }) {
  return (
    <li
      className={cn(
        "grid grid-cols-[auto_minmax(0,1fr)] content-center items-center gap-x-3 px-3 py-2.5",
        "board:grid-cols-[auto_minmax(0,1fr)_minmax(0,1.15fr)] board:gap-x-5 board:px-7",
        isHere ? "bg-[var(--q-bg-plate)]" : "bg-[var(--q-bg-surface)]",
      )}
    >
      {/* The drawing leaves room above for a raised arm, which none has here: up, to the middle. */}
      <Semaphore
        state={signal}
        className="row-span-2 -translate-y-[17%] board:row-span-1 board:h-[4.5rem] board:w-[2.95rem]"
      />
      <span className="q-display text-xl font-semibold board:text-2xl">{name}</span>
      <span className={cn("text-sm board:text-lg", isHere && "font-medium", NOTE_COLOUR[isHere ? signal : "idle"])}>
        {note}
      </span>
    </li>
  );
}

const BackLink = ({ className }: { className: string }) => (
  <a
    href="/"
    className={cn(
      "min-h-11 items-center text-sm font-medium underline underline-offset-4 hover:no-underline",
      className,
    )}
  >
    Back to rjasti.com
  </a>
);

/**
 * The page in front of Quant: a departure board of the line, beside the form. Its first stop is
 * signing in, and says where the reader stands; the five steps lie ahead. It is all that shows
 * when the app is out of reach (ADR-035, ADR-038).
 */
function DepartureBoard({ signal, note, children }: { signal: SignalState; note: string; children: ReactNode }) {
  const { theme, toggleTheme } = usePreferences();
  const switchTheme = `Theme: ${theme}. Switch to ${theme === "dark" ? "light" : "dark"}.`;

  return (
    <div className="mx-auto flex min-h-screen max-w-[90rem] flex-col gap-5 px-4 pt-3 pb-5 board:px-10 board:pt-5 board:pb-10">
      <div className="flex items-center gap-2 sm:gap-4">
        <p className="mr-auto text-xl leading-none board:text-2xl">
          <Logo />
        </p>
        <p className="q-display bg-[var(--q-plate-paper)] px-2 py-1 text-xs font-semibold whitespace-nowrap text-[var(--q-on-plate-paper)]">
          Paper trading only
        </p>
        <BackLink className="hidden board:inline-flex" />
        <Button variant="ghost" size="icon" onClick={toggleTheme} title={switchTheme} aria-label={switchTheme}>
          {theme === "dark" ? <Sun className="h-5 w-5" /> : <Moon className="h-5 w-5" />}
        </Button>
      </div>

      <div className="grid flex-1 content-start gap-5 board:content-stretch board:grid-cols-[minmax(0,1.75fr)_minmax(0,1fr)] board:gap-14">
        <div className="flex w-full max-w-md flex-col justify-center justify-self-center">
          <main>{children}</main>
          <BackLink className="mt-1 inline-flex self-start board:hidden" />
        </div>

        <section
          aria-labelledby="quant-board"
          data-quant-theme="dark"
          className="flex flex-col bg-[var(--q-bg-masthead)] p-1.5 text-[var(--q-text-primary)] board:order-first"
        >
          <h2 id="quant-board" className="px-3 pt-3 pb-3.5 text-lg board:px-5 board:text-xl">
            From an idea to paper trading, calling at
          </h2>
          <ol className="grid flex-1 gap-1 board:auto-rows-[minmax(auto,1fr)]">
            <Stop name="Sign in" note={note} signal={signal} isHere />
            {STEP_IDS.map((id) => (
              <Stop key={id} name={STEP_LABELS[id]} note={STEP_NOTES[id]} signal="idle" />
            ))}
          </ol>
        </section>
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

function LoginScreen() {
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
      <DepartureBoard signal="wait" note="Waiting for your code">
        <GateTitle title="One more check">
          Enter the 6-digit code from your authenticator app, or a{" "}
          <span className="whitespace-nowrap">10-character</span> recovery code.
        </GateTitle>
        {/* A form of its own, so that its box takes the focus. */}
        <form key="code" onSubmit={submitTwoFactor} noValidate className="space-y-5">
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
      </DepartureBoard>
    );
  }

  return (
    <DepartureBoard signal="wait" note="Waiting for you">
      <GateTitle title="Sign in to Quant">Use your rjasti.com account. Quant is not open to everyone.</GateTitle>
      <form key="password" onSubmit={submitCredentials} noValidate className="space-y-5">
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
          className="-mt-2 inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-4 hover:no-underline"
        >
          Forgot your password?
        </a>
      </form>
    </DepartureBoard>
  );
}

/** Every state in which Quant is not open yet. */
export function ClosedGate({
  gate,
  onRecheck,
  onSignOut,
}: {
  gate: Exclude<GateState, "admitted">;
  onRecheck: () => void;
  onSignOut: () => void;
}) {
  if (gate === "signin") return <LoginScreen />;

  if (gate === "loading") {
    return (
      <DepartureBoard signal="idle" note="Checking your access">
        {/* About as tall as the form it stands in for, so that the board under it stays where it is. */}
        <div className="min-h-[25rem] sm:min-h-[23.5rem] board:min-h-0">
          <LoadingState message="Checking Quant access…" />
        </div>
      </DepartureBoard>
    );
  }

  if (gate === "unavailable") {
    return (
      <DepartureBoard signal="stop" note="Not open to this account">
        <GateTitle title="Quant is not available">This account cannot open it.</GateTitle>
        <Button className="self-start" onClick={onSignOut}>
          Sign out
        </Button>
      </DepartureBoard>
    );
  }

  return (
    <DepartureBoard signal="wait" note="No answer from the server">
      <GateTitle title="Could not check access">The server did not answer. Try again in a moment.</GateTitle>
      <Button variant="primary" className="self-start" leftIcon={<RefreshCw className="h-4 w-4" />} onClick={onRecheck}>
        Try again
      </Button>
    </DepartureBoard>
  );
}
