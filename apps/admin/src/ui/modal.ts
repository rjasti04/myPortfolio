import { type ReactNode, useEffect, useRef } from "react";

export interface ModalProps {
  title: string;
  onClose: () => void;
  children: ReactNode;
  /** Below the body, apart from it: the form's buttons. */
  footer?: ReactNode;
}

/**
 * The browser's own modal `<dialog>`: the page behind is inert, Escape closes it, and the
 * focus goes back to what opened it. The page's scroll is held by `app.css`. Render it to
 * open it, stop rendering it to close it.
 */
export function useModal() {
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const node = dialog.current;
    const opener = document.activeElement;
    node?.showModal();
    // The browser may close it itself on a repeated Escape, whatever `cancel` says. While it
    // is still rendered the owner has not let it go (it may be asking first), so open it
    // again: shut but mounted, it would be hidden with the page behind no longer inert.
    const reopen = () => {
      if (node && node.isConnected && !node.open) node.showModal();
    };
    node?.addEventListener("close", reopen);
    return () => {
      node?.removeEventListener("close", reopen);
      node?.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus();
    };
  }, []);
  return dialog;
}

export const closing = (onClose: () => void) => ({
  onCancel: (event: { preventDefault: () => void }) => {
    event.preventDefault();
    onClose();
  },
  // The browser may close it itself on a second Escape.
  onClose,
});
