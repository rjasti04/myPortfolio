import { clsx } from "clsx";
import { X } from "lucide-react";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useRef, useState } from "react";
import { Button } from "@/ui/Button";

export interface Notice {
  text: string;
  tone?: "ok" | "error";
  /** Something to do about it: Undo, Try again. */
  action?: { label: string; hint?: string; run: () => Promise<unknown> | void };
}

const NoticeContext = createContext<(notice: Notice) => void>(() => {});

/** Says what has just happened, at the foot of the page. */
export const useNotify = () => useContext(NoticeContext);

const SHOWN_FOR = 6000;

/**
 * One line at a time, the newest replacing the one before. It is inside the admitted part of
 * the page, so a notice of one account never shows to the next.
 */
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

  /** Back to where the focus came from, or to the tab's title. */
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
      close();
    }
  };

  return (
    <NoticeContext value={notify}>
      {children}
      <div
        ref={region}
        role="status"
        aria-label="Latest change"
        className="pointer-events-none fixed inset-x-0 bottom-0 z-30 flex justify-center px-3 pb-[calc(1rem+env(safe-area-inset-bottom))] sm:justify-end sm:px-4"
        onFocus={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget)) from.current = event.relatedTarget;
        }}
      >
        {notice && (
          <div
            className={clsx(
              "pointer-events-auto flex max-w-xl items-center gap-2 rounded-lg border py-1 pr-1 pl-3 shadow-lift",
              notice.tone === "error" ? "border-transparent bg-bad-tint text-fg" : "border-line bg-surface text-fg",
            )}
          >
            <p className="min-w-0 py-1 text-sm">{notice.text}</p>
            {notice.action && (
              <Button
                look="quiet"
                isBusy={isBusy}
                aria-label={notice.action.hint}
                onClick={() => void run((notice.action as NonNullable<Notice["action"]>).run)}
              >
                {notice.action.label}
              </Button>
            )}
            <Button isIcon look="quiet" icon={X} aria-label="Dismiss" onClick={close} />
          </div>
        )}
      </div>
    </NoticeContext>
  );
}
