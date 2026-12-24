import { clsx } from "clsx";
import { X } from "lucide-react";
import { useId } from "react";
import { Button } from "./Button";
import { closing, type ModalProps, useModal } from "./modal";

/**
 * A panel from the side, modal: a scrim over the page, the page behind it inert and its
 * scroll locked, Escape or Close to leave. Full width on a phone. Users' account panel at
 * 1024 px and below (R16).
 */
export function Sheet({
  title,
  onClose,
  children,
  footer,
  className,
  closeLabel = "Close",
}: ModalProps & {
  className?: string;
  /** What the close button says it closes: "Close account panel". */
  closeLabel?: string;
}) {
  const dialog = useModal();
  const titleId = useId();
  return (
    <dialog
      ref={dialog}
      aria-labelledby={titleId}
      className={clsx(
        "animate-sheet m-0 ml-auto hidden h-dvh max-h-none w-full max-w-none flex-col border-l border-line bg-surface text-fg shadow-lift sm:w-[min(32rem,100vw)]",
        "open:flex",
        className,
      )}
      {...closing(onClose)}
    >
      <div className="flex min-h-12 items-center justify-between gap-4 border-b border-line px-4">
        <h2 id={titleId} className="text-lg font-semibold">
          {title}
        </h2>
        <Button isIcon look="quiet" icon={X} aria-label={closeLabel} className="-mr-1.5" onClick={onClose} />
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-4">{children}</div>
      {footer && (
        <div className="flex flex-wrap justify-end gap-2 border-t border-line px-4 py-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
          {footer}
        </div>
      )}
    </dialog>
  );
}
