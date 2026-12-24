import { Check as Tick, Copy, Eye, EyeOff } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { ONCE } from "@/domain/vault";
import { Button } from "@/ui/Button";
import { Field, TextInput } from "@/ui/Field";
import { useCopy } from "./shared";

interface OnceProps {
  /** "Generated password" after an add, "New password" after a rotate. */
  heading: string;
  password: string;
  onDone: () => void;
}

/**
 * A password the server generated, shown once and masked until asked. It lives in the page's
 * state alone, and goes with "I have saved it", with the page and with the session.
 */
export function Once({ heading, password, onDone }: OnceProps) {
  const [isShown, setIsShown] = useState(false);
  const box = useRef<HTMLInputElement>(null);
  const copy = useCopy();

  useEffect(() => box.current?.focus(), []);

  return (
    <div role="group" aria-label={heading} className="grid gap-3 rounded-lg bg-panel px-4 py-4 sm:px-5">
      <p className="font-bold">{heading}</p>
      <p className="max-w-prose text-sm text-soft">{ONCE.hint}</p>
      <Field label={ONCE.field} className="max-w-md">
        {(control) => (
          <TextInput
            {...control}
            ref={box}
            type={isShown ? "text" : "password"}
            readOnly
            autoComplete="off"
            spellCheck={false}
            autoCapitalize="off"
            className="font-mono"
            value={password}
          />
        )}
      </Field>
      <div className="flex flex-wrap gap-2">
        <Button
          icon={isShown ? EyeOff : Eye}
          aria-pressed={isShown}
          aria-label={ONCE.showLabel}
          onClick={() => setIsShown((now) => !now)}
        >
          {isShown ? ONCE.hide : ONCE.show}
        </Button>
        <Button icon={Copy} aria-label={ONCE.copyLabel} onClick={() => void copy(password)}>
          Copy
        </Button>
        <Button look="primary" icon={Tick} onClick={onDone}>
          {ONCE.done}
        </Button>
      </div>
    </div>
  );
}
