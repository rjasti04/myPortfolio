import {
  createContext,
  lazy,
  Suspense,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type FormEvent,
  type ReactNode,
} from "react";
import { Lock } from "lucide-react";
import { quantSend, type QuantApiResult } from "@/api/client";
import { API_MESSAGES } from "@/api/messages";
import { Button } from "@/components/ui/Button";
import { InlineAlert } from "@/components/ui/States";
import { useAuth } from "./AuthContext";

const Dialog = lazy(() => import("@/components/ui/Dialog").then((m) => ({ default: m.Dialog })));

interface PendingPrompt {
  resolve: (granted: boolean) => void;
}

interface StepUpContextValue {
  withStepUp: <T>(request: () => Promise<QuantApiResult<T>>) => Promise<QuantApiResult<T> | null>;
}

const StepUpContext = createContext<StepUpContextValue | null>(null);

export function StepUpProvider({ children }: { children: ReactNode }) {
  const { gate, user, isAdmin } = useAuth();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const pendingRef = useRef<PendingPrompt | null>(null);
  const sessionRef = useRef({ gate, isAdmin, userId: user?.id ?? null });
  sessionRef.current = { gate, isAdmin, userId: user?.id ?? null };

  const needsCode = user?.is_totp_enabled !== false;

  const closeWith = useCallback((granted: boolean) => {
    setPassword("");
    setCode("");
    setError(null);
    setSubmitting(false);
    setOpen(false);
    const pending = pendingRef.current;
    pendingRef.current = null;
    pending?.resolve(granted);
  }, []);

  // Immediately clear and cancel any open step-up dialog on sign-out, account switch, or role drop.
  useEffect(() => {
    closeWith(false);
  }, [gate, isAdmin, user?.id, closeWith]);

  const promptStepUp = useCallback((): Promise<boolean> => {
    if (pendingRef.current) {
      pendingRef.current.resolve(false);
      pendingRef.current = null;
    }
    setPassword("");
    setCode("");
    setError(null);
    setOpen(true);
    return new Promise<boolean>((resolve) => {
      pendingRef.current = { resolve };
    });
  }, []);

  const withStepUp = useCallback(
    async <T,>(request: () => Promise<QuantApiResult<T>>): Promise<QuantApiResult<T> | null> => {
      const startUserId = sessionRef.current.userId;
      const first = await request();
      // Step-up is admin-only (ADR-037): research-only superusers never see the modal.
      if (
        first.status === 403 &&
        first.code === "step_up_required" &&
        sessionRef.current.gate === "admitted" &&
        sessionRef.current.isAdmin
      ) {
        const granted = await promptStepUp();
        if (
          !granted ||
          sessionRef.current.gate !== "admitted" ||
          !sessionRef.current.isAdmin ||
          sessionRef.current.userId !== startUserId
        ) {
          return null;
        }
        return request();
      }
      return first;
    },
    [promptStepUp]
  );

  const handleSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (!password) {
      setError("Enter your password.");
      return;
    }
    if (needsCode && !/^\d{6}$/.test(code.trim())) {
      setError("Enter the 6-digit code from your authenticator app.");
      return;
    }

    setSubmitting(true);
    setError(null);

    const payload: Record<string, string> = { password };
    if (needsCode) payload.code = code.trim();

    const result = await quantSend("/step-up", { method: "POST", json: payload });
    if (result.ok) {
      closeWith(true);
      return;
    }

    setPassword("");
    setCode("");
    setSubmitting(false);

    const mapped = result.code ? API_MESSAGES[result.code] : undefined;
    if (mapped) {
      setError(mapped);
    } else if (result.status === 401) {
      setError("Your session has ended. Sign in again to continue.");
    } else if (result.status === 400 || result.status === 403) {
      setError("That password or code was not accepted.");
    } else {
      setError(result.message || "Something went wrong. Try again.");
    }
  };

  const value = useMemo(() => ({ withStepUp }), [withStepUp]);

  return (
    <StepUpContext.Provider value={value}>
      {children}
      {open && isAdmin && gate === "admitted" && (
        <Suspense fallback={null}>
          <Dialog
            open={open}
            onOpenChange={(next) => {
              if (!next && !submitting) closeWith(false);
            }}
            preventClose={submitting}
            title="Confirm it is you"
            description="This action raises risk, so it requires your password and 6-digit authenticator code."
            maxWidthClass="max-w-md"
          >
            <form onSubmit={handleSubmit} noValidate className="space-y-4">
              <div className="space-y-1">
                <label
                  htmlFor="quant-stepup-password"
                  className="block text-xs font-medium text-[var(--q-text-secondary)]"
                >
                  Password
                </label>
                <input
                  id="quant-stepup-password"
                  name="password"
                  type="password"
                  autoComplete="current-password"
                  maxLength={256}
                  required
                  autoFocus
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className="h-9 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-3 text-sm text-[var(--q-text-primary)]"
                />
              </div>

              {needsCode && (
                <div className="space-y-1">
                  <label
                    htmlFor="quant-stepup-code"
                    className="block text-xs font-medium text-[var(--q-text-secondary)]"
                  >
                    6-digit authenticator code
                  </label>
                  <input
                    id="quant-stepup-code"
                    name="code"
                    type="text"
                    inputMode="numeric"
                    pattern="\d{6}"
                    maxLength={6}
                    autoComplete="one-time-code"
                    value={code}
                    onChange={(e) => setCode(e.target.value)}
                    className="q-num h-9 w-full rounded-[var(--q-radius-sm)] border border-[var(--q-border-default)] bg-[var(--q-bg-inset)] px-3 text-sm text-[var(--q-text-primary)]"
                  />
                </div>
              )}

              {error && <InlineAlert tone="negative">{error}</InlineAlert>}

              <div className="flex items-center justify-end gap-2 pt-2">
                <Button
                  variant="outline"
                  onClick={() => closeWith(false)}
                  disabled={submitting}
                >
                  Cancel
                </Button>
                <Button
                  type="submit"
                  variant="primary"
                  loading={submitting}
                  leftIcon={<Lock className="h-3.5 w-3.5" />}
                >
                  Confirm
                </Button>
              </div>
            </form>
          </Dialog>
        </Suspense>
      )}
    </StepUpContext.Provider>
  );
}

export function useStepUp(): StepUpContextValue {
  const ctx = useContext(StepUpContext);
  if (!ctx) throw new Error("useStepUp must be used within StepUpProvider");
  return ctx;
}
