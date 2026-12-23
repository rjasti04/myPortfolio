import { Check as Tick } from "lucide-react";
import { type FormEvent, type ReactNode, useCallback, useEffect, useId, useRef, useState } from "react";
import { TERMS, TERMS_ACK, TERMS_UNTICKED, termsButton, termsMode, termsTitle } from "@/domain/automation";
import { Button } from "@/ui/Button";
import { Dialog } from "@/ui/Dialog";

interface Asked {
  id: number;
  mode: string | null;
  isAgain: boolean;
  answer: (isAccepted: boolean) => void;
}

/**
 * The terms of automatic submission, before an automatic mode or "Confirm again". The
 * question resolves true only with the box ticked. The step-up, when the server asks for
 * one, comes after it.
 */
export function useTerms(): [ask: (mode: string | null, isAgain?: boolean) => Promise<boolean>, dialog: ReactNode] {
  const [asked, setAsked] = useState<Asked | null>(null);
  const open = useRef<Asked["answer"] | null>(null);
  const count = useRef(0);

  const ask = useCallback(
    (mode: string | null, isAgain = false) =>
      new Promise<boolean>((resolve) => {
        open.current?.(false);
        const id = ++count.current;
        const answer = (isAccepted: boolean) => {
          if (open.current !== answer) return;
          open.current = null;
          setAsked((now) => (now?.id === id ? null : now));
          resolve(isAccepted);
        };
        open.current = answer;
        setAsked({ id, mode, isAgain, answer });
      }),
    [],
  );

  // The page has gone: whoever waits hears no.
  useEffect(() => () => open.current?.(false), []);

  const dialog = asked && <TermsDialog key={asked.id} {...asked} />;
  return [ask, dialog];
}

function TermsDialog({ mode, isAgain, answer }: Asked) {
  const [isTicked, setIsTicked] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const box = useRef<HTMLInputElement>(null);
  const id = useId();
  const about = termsMode(mode);

  useEffect(() => {
    // After the dialog has opened, which gives the focus to its first button.
    const frame = requestAnimationFrame(() => box.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, []);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!isTicked) {
      setProblem(TERMS_UNTICKED);
      box.current?.focus();
      return;
    }
    answer(true);
  };

  return (
    <Dialog title={termsTitle(isAgain)} onClose={() => answer(false)}>
      <form noValidate onSubmit={submit} className="grid gap-3">
        {about && <p className="text-sm text-soft">{about}</p>}
        <ul className="grid list-disc gap-1.5 pl-5 text-sm">
          {TERMS.map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
        <div className="flex min-h-11 items-start gap-2.5 py-1.5">
          <input
            ref={box}
            id={`${id}-ack`}
            type="checkbox"
            name="automation_terms_ack"
            checked={isTicked}
            aria-invalid={problem ? true : undefined}
            aria-describedby={problem ? `${id}-problem` : undefined}
            onChange={(event) => {
              setIsTicked(event.target.checked);
              if (event.target.checked) setProblem(null);
            }}
            className="mt-0.5 size-4 shrink-0 accent-brand"
          />
          <label htmlFor={`${id}-ack`} className="text-sm font-semibold">
            {TERMS_ACK}
          </label>
        </div>
        {problem && (
          <p id={`${id}-problem`} role="alert" className="text-sm font-semibold text-bad-text">
            {problem}
          </p>
        )}
        <div className="mt-2 flex flex-wrap justify-end gap-2">
          <Button onClick={() => answer(false)}>Cancel</Button>
          <Button type="submit" look="primary" icon={Tick}>
            {termsButton(isAgain)}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
