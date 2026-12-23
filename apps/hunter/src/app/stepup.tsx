import { Lock } from "lucide-react";
import {
  createContext,
  type FormEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useContext,
  useEffect,
  useId,
  useRef,
  useState,
} from "react";
import { HunterError, hasCode, messageOf, request } from "@/api/client";
import type { StepUpGrant } from "@/api/types";
import { CODE_PATTERN, intro, MISSING, missing, PASSWORD_MAX, refusal, TITLE } from "@/domain/stepup";
import { Button } from "@/ui/Button";
import { Dialog } from "@/ui/Dialog";
import { Field, TextInput } from "@/ui/Field";
import { useSession } from "./session";

/** How an action that may need a step-up ended. Not done: the confirmation was cancelled. */
export type Outcome<T> = { isDone: true; value: T } | { isDone: false };

/**
 * Runs `action`. When the server answers 403 `step_up_required`, asks for the password (and
 * the code), then runs it once more: the grant is spent by that one action. Resolves not done
 * on Cancel, on a newer step-up and when the session ends. Any other failure is thrown, the
 * retry's included.
 */
export type WithStepUp = <T>(action: () => Promise<T>) => Promise<Outcome<T>>;

const StepUpContext = createContext<WithStepUp>(async (action) => ({ isDone: true, value: await action() }));

/** For a change the server may want the password for: adding an AI key, an automatic mode, consent, Resume. */
export const useStepUp = () => useContext(StepUpContext);

/** A grant, not done, or a refusal that takes Hunter away and goes on to the gate. */
type Answer = boolean | HunterError;

/**
 * Holds the one step-up dialog of the session. A newer step-up replaces an open one, which
 * then resolves not done, unless that one's confirmation is on its way: then the newer one is
 * not done, so that no grant is made for a dialog that is gone. It lives inside the
 * admission, so the session ending closes it.
 */
export function StepUps({ children }: { children: ReactNode }) {
  const { user, signal } = useSession();
  const [asked, setAsked] = useState<{ id: number; answer: (answer: Answer) => void } | null>(null);
  const open = useRef<((answer: Answer) => void) | null>(null);
  /** The open dialog's confirmation is on its way. */
  const verifying = useRef(false);
  const count = useRef(0);

  const ask = useCallback(
    () =>
      new Promise<boolean>((resolve, reject) => {
        if (open.current && verifying.current) return resolve(false);
        open.current?.(false);
        const id = ++count.current;
        const answer = (given: Answer) => {
          if (open.current !== answer) return;
          open.current = null;
          setAsked((now) => (now?.id === id ? null : now));
          if (given instanceof HunterError) reject(given);
          else resolve(given);
        };
        open.current = answer;
        setAsked({ id, answer });
      }),
    [],
  );

  // The session is over: whoever waits hears that nothing was done.
  useEffect(() => () => open.current?.(false), []);

  const withStepUp = useCallback<WithStepUp>(
    async (action) => {
      try {
        return { isDone: true, value: await action() };
      } catch (error) {
        if (!hasCode(error, "step_up_required")) throw error;
      }
      if (signal.aborted || !(await ask()) || signal.aborted) return { isDone: false };
      return { isDone: true, value: await action() };
    },
    [ask, signal],
  );

  return (
    <StepUpContext value={withStepUp}>
      {children}
      {asked && (
        <StepUpDialog
          key={asked.id}
          needsCode={Boolean(user.is_totp_enabled)}
          verifying={verifying}
          onAnswer={asked.answer}
        />
      )}
    </StepUpContext>
  );
}

/**
 * The password, and the code when two-step login is on. What is typed lives here only, and
 * goes when the dialog closes. While the confirmation is on its way the dialog stays: a grant
 * made after a Cancel would wait unspent for its five minutes, and let the next sensitive
 * action through without a question.
 */
function StepUpDialog({
  needsCode,
  verifying,
  onAnswer,
}: {
  needsCode: boolean;
  /** Shared with the holder, which then lets no newer step-up replace this one. */
  verifying: RefObject<boolean>;
  onAnswer: (answer: Answer) => void;
}) {
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const [problem, setProblem] = useState<string | null>(null);
  const [isVerifying, setIsVerifying] = useState(false);
  const isOpen = useRef(true);
  const passwordBox = useRef<HTMLInputElement>(null);
  const codeBox = useRef<HTMLInputElement>(null);
  const id = useId();

  useEffect(() => {
    isOpen.current = true;
    verifying.current = false;
    // After the dialog has opened, which gives the focus to its first button.
    const frame = requestAnimationFrame(() => passwordBox.current?.focus());
    return () => {
      isOpen.current = false;
      cancelAnimationFrame(frame);
    };
    // The holder's ref: the same object for as long as the session lasts.
  }, [verifying]);

  const cancel = () => {
    if (!verifying.current) return onAnswer(false);
    // The browser closes a modal dialog itself on a second Escape. It stays until the answer comes.
    const node = passwordBox.current?.closest("dialog");
    if (node && !node.open) node.showModal();
  };

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (verifying.current) return;
    const absent = missing(password, needsCode ? code : null);
    if (absent) {
      setProblem(MISSING[absent]);
      (absent === "password" ? passwordBox : codeBox).current?.focus();
      return;
    }
    const body: { password: string; code?: string } = { password };
    if (needsCode) body.code = code.trim();
    verifying.current = true;
    setIsVerifying(true);
    setProblem(null);
    try {
      await request<StepUpGrant>("/step-up", { method: "POST", json: body });
    } catch (error) {
      if (!isOpen.current) return;
      verifying.current = false;
      setIsVerifying(false);
      if (error instanceof HunterError && error.isDenied) return onAnswer(error);
      setPassword("");
      setCode("");
      setProblem(error instanceof HunterError ? refusal(error.status, error.code, error.message) : messageOf(error));
      passwordBox.current?.focus();
      return;
    }
    verifying.current = false;
    if (isOpen.current) onAnswer(true);
  };

  return (
    <Dialog title={TITLE} onClose={cancel}>
      <form noValidate onSubmit={(event) => void submit(event)} className="grid gap-3">
        <p className="text-soft">{intro(needsCode)}</p>
        <Field label="Password">
          {(control) => (
            <TextInput
              {...control}
              ref={passwordBox}
              type="password"
              name="password"
              required
              autoComplete="current-password"
              maxLength={PASSWORD_MAX}
              value={password}
              onChange={(event) => setPassword(event.target.value)}
            />
          )}
        </Field>
        {needsCode && (
          <Field label="6-digit code">
            {(control) => (
              <TextInput
                {...control}
                ref={codeBox}
                type="text"
                name="code"
                required
                inputMode="numeric"
                pattern={CODE_PATTERN.source.slice(1, -1)}
                maxLength={6}
                autoComplete="one-time-code"
                value={code}
                onChange={(event) => setCode(event.target.value)}
              />
            )}
          </Field>
        )}
        {problem && (
          <p id={`${id}-problem`} role="alert" className="text-sm font-semibold text-bad-text">
            {problem}
          </p>
        )}
        <div className="mt-2 flex flex-wrap justify-end gap-2">
          <Button aria-disabled={isVerifying || undefined} onClick={cancel}>
            Cancel
          </Button>
          <Button type="submit" look="primary" icon={Lock} isBusy={isVerifying}>
            Confirm
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
