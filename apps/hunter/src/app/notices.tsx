import { clsx } from "clsx";
import { X } from "lucide-react";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from "react";
import { Button, ButtonLink } from "@/ui/Button";

export interface Notice {
  text: string;
  tone?: "ok" | "error";
  /** Somewhere to go, or something to do. */
  action?: { label: string; hint?: string } & ({ to: string } | { run: () => Promise<unknown> | void });
}

const NoticeContext = createContext<(notice: Notice) => void>(() => {});
export const useNotify = () => useContext(NoticeContext);

const SHOWN_FOR = 6000;

/** What has just happened, at the bottom of the page. The newest replaces the one before it. */
export function Notices({ children }: { children: ReactNode }) {
  const [notice, setNotice] = useState<Notice | null>(null);
  const [isBusy, setIsBusy] = useState(false);
  const from = useRef<Element | null>(null);
  const region = useRef<HTMLDivElement>(null);

  const notify = useCallback((next: Notice) => setNotice(next), []);

  useEffect(() => {
    // One that offers something, or says what went wrong, waits to be read.
    if (!notice || notice.action || notice.tone === "error") return;
    const timer = setTimeout(() => setNotice(null), SHOWN_FOR);
    return () => clearTimeout(timer);
  }, [notice]);

  /** Back to where the focus came from, or to the page's title. */
  const leave = () => {
    if (!region.current?.contains(document.activeElement)) return;
    const back = from.current?.isConnected ? from.current : document.querySelector("h1");
    if (back instanceof HTMLElement) back.focus();
  };

  const close = () => {
    leave();
    setNotice(null);
  };

  const run = async (action: () => Promise<unknown> | void) => {
    setIsBusy(true);
    try {
      await action();
    } finally {
      setIsBusy(false);
      leave();
    }
  };

  const { action } = notice ?? {};
  return (
    <NoticeContext value={notify}>
      {children}
      <div
        ref={region}
        role="status"
        aria-label="Latest change"
        className="pointer-events-none fixed inset-x-0 bottom-0 z-30 flex justify-center px-3 pb-[calc(4.75rem+env(safe-area-inset-bottom))] lg:pb-5 lg:pl-60"
        onFocus={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) from.current = event.relatedTarget;
        }}
      >
        {notice && (
          <div
            className={clsx(
              "pointer-events-auto flex max-w-xl items-center gap-2 rounded-lg py-1.5 pr-1.5 pl-4 shadow-float",
              notice.tone === "error" ? "bg-bad text-on-brand" : "bg-rail text-on-rail",
              "on-rail",
            )}
          >
            <p className="min-w-0 py-1 text-sm">{notice.text}</p>
            {action &&
              ("to" in action ? (
                <ButtonLink to={action.to} look="onRail" aria-label={action.hint} onClick={close}>
                  {action.label}
                </ButtonLink>
              ) : (
                <Button look="onRail" isBusy={isBusy} aria-label={action.hint} onClick={() => void run(action.run)}>
                  {action.label}
                </Button>
              ))}
            <Button isIcon look="onRail" icon={X} aria-label="Dismiss" onClick={close} />
          </div>
        )}
      </div>
    </NoticeContext>
  );
}
