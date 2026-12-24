import { Copy } from "lucide-react";
import { useRef, useState } from "react";
import { useNotify } from "@/app/notices";
import { FORWARD_BOX } from "@/domain/mail";
import { Button } from "@/ui/Button";
import { type Said, SaidLine } from "./said";

/** Selects the address, for the reader to copy it themselves. */
function select(node: HTMLElement | null) {
  if (!node) return;
  try {
    const range = document.createRange();
    range.selectNodeContents(node);
    const selection = window.getSelection();
    selection?.removeAllRanges();
    selection?.addRange(range);
  } catch {
    // Nothing more to offer: the address is on the page as text.
  }
}

/** The forwarding address, with Copy and the steps to use it. */
export function Forwarding({ address }: { address: string }) {
  const notify = useNotify();
  const code = useRef<HTMLElement>(null);
  const [isCopying, setIsCopying] = useState(false);
  const [said, setSaid] = useState<Said | null>(null);

  const copy = async () => {
    if (isCopying) return;
    setIsCopying(true);
    try {
      if (!navigator.clipboard?.writeText) throw new Error("The clipboard is not there");
      await navigator.clipboard.writeText(address);
      setSaid(null);
      notify({ text: FORWARD_BOX.copied });
    } catch {
      select(code.current);
      setSaid({ tone: "info", text: FORWARD_BOX.pressKeys });
      notify({ text: FORWARD_BOX.selected });
    } finally {
      setIsCopying(false);
    }
  };

  return (
    <div className="mt-4 rounded-md border border-line p-3">
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="min-w-0 [overflow-wrap:anywhere]">
          <span>{FORWARD_BOX.lead}</span>
          <code ref={code} className="font-semibold">
            {address}
          </code>
        </p>
        <Button icon={Copy} aria-label={FORWARD_BOX.copyLabel} isBusy={isCopying} onClick={() => void copy()}>
          {FORWARD_BOX.copy}
        </Button>
      </div>
      <SaidLine said={said} className="mt-2" />
      <ol className="mt-3 list-decimal space-y-1 pl-5 text-sm text-soft">
        {FORWARD_BOX.steps.map((step) => (
          <li key={step}>{step}</li>
        ))}
      </ol>
    </div>
  );
}
