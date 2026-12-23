import { useRef } from "react";
import { useDialog } from "@/lib/dialog";
import { answer, useQuestion } from "./confirm";

export function ConfirmDialog() {
  const asked = useQuestion();
  const dialog = useRef<HTMLDivElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  const isOpen = asked?.isOpen ?? false;
  useDialog(dialog, isOpen, {
    onClose: () => answer(false),
    // A stray Enter should land on the safe choice.
    initialFocus: () => cancel.current,
    swipePanel: dialog,
  });
  if (!asked) return null;
  const { title, body, confirmLabel, cancelLabel = "Cancel", isDestructive = true } = asked.question;
  return (
    <div
      ref={dialog}
      className={isOpen ? "confirm-modal active" : "confirm-modal"}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby="confirm-modal-title"
      aria-describedby="confirm-modal-body"
      aria-hidden={!isOpen}
    >
      <div className="confirm-modal-panel">
        <h2 className="confirm-modal-title" id="confirm-modal-title">
          {title}
        </h2>
        <p className="confirm-modal-body" id="confirm-modal-body">
          {body}
        </p>
        <div className="confirm-modal-actions">
          <button
            type="button"
            className="btn btn-outline confirm-modal-cancel"
            ref={cancel}
            onClick={() => answer(false)}
          >
            {cancelLabel}
          </button>
          <button
            type="button"
            className={isDestructive ? "btn confirm-modal-confirm is-destructive" : "btn confirm-modal-confirm"}
            onClick={() => answer(true)}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}
