import { clsx } from "clsx";
import { X } from "lucide-react";
import { type ReactNode, useEffect, useId, useRef } from "react";
import { Button } from "./Button";

interface DialogProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** Asks something, so it has no close button of its own. */
  isQuestion?: boolean;
  className?: string;
}

/**
 * The browser's own modal dialog. It keeps the page behind out of reach, closes with
 * Escape, and gives the focus back. Render it to open it, stop rendering it to close it.
 */
export function Dialog({ title, onClose, children, isQuestion = false, className }: DialogProps) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();

  useEffect(() => {
    const node = dialog.current;
    const opener = document.activeElement;
    node?.showModal();
    return () => {
      node?.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);

  return (
    <dialog
      ref={dialog}
      role={isQuestion ? "alertdialog" : undefined}
      aria-labelledby={titleId}
      className={clsx(
        "m-auto w-[min(34rem,calc(100vw-2rem))] rounded-lg bg-panel p-5 text-ink shadow-float sm:p-6",
        "max-h-[calc(100dvh-2rem)] overflow-y-auto overscroll-contain",
        className,
      )}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      // The browser may close it itself on a second Escape.
      onClose={onClose}
    >
      <div className="flex items-start justify-between gap-4">
        <h2 id={titleId} className="text-xl font-bold">
          {title}
        </h2>
        {!isQuestion && (
          <Button isIcon look="quiet" icon={X} aria-label="Close" className="-mt-1 -mr-2" onClick={onClose} />
        )}
      </div>
      <div className="mt-3">{children}</div>
    </dialog>
  );
}
