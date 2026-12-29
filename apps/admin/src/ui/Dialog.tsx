import { X } from "lucide-react";
import { useId } from "react";
import { Button } from "./Button";
import { closing, type ModalProps, useModal } from "./modal";

export function Dialog({
  title,
  onClose,
  children,
  footer,
  isQuestion = false,
}: ModalProps & {
  /** Asks something, so it has no close button of its own: Cancel is in its footer. */
  isQuestion?: boolean;
}) {
  const dialog = useModal();
  const titleId = useId();
  return (
    <dialog
      ref={dialog}
      role={isQuestion ? "alertdialog" : undefined}
      aria-labelledby={titleId}
      className="m-auto max-h-[calc(100dvh-2rem)] w-[min(30rem,calc(100vw-2rem))] overflow-y-auto overscroll-contain rounded-xl border border-line bg-surface p-5 text-fg shadow-lift"
      {...closing(onClose)}
    >
      <div className="flex items-start justify-between gap-4">
        <h2 id={titleId} className="text-xl font-semibold tracking-tight">
          {title}
        </h2>
        {!isQuestion && (
          <Button isIcon look="quiet" icon={X} aria-label="Close" className="-mt-1.5 -mr-1.5" onClick={onClose} />
        )}
      </div>
      <div className="mt-2">{children}</div>
      {footer && <div className="mt-5 flex flex-wrap justify-end gap-2">{footer}</div>}
    </dialog>
  );
}
