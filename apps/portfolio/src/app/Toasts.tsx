import { useEffect, useState } from "react";
import { Icon } from "@/components/Icon";
import { removeToast, type ToastMessage, useToasts } from "./toasts";

const SHOW_MS = 3200;
/** Removal waits for the slide-out, but not for one that never runs (reduced motion, a hidden tab). */
const LEAVE_MS = 400;
const ICONS = { success: "check", error: "exclamation-circle", info: "info-circle" };

export default function Toasts() {
  return useToasts().map((toast) => <Toast key={toast.id} toast={toast} />);
}

function Toast({ toast: { id, kind, text } }: { toast: ToastMessage }) {
  const [phase, setPhase] = useState<"entering" | "shown" | "leaving">("entering");
  /** Pointer or focus on it: 3.2 seconds is not long enough to read a two-line error (WCAG 2.2.1). */
  const [isHeld, setIsHeld] = useState(false);

  useEffect(() => {
    if (phase === "entering") {
      // Two frames: one to paint it off screen, one to start the slide from there.
      let frame = requestAnimationFrame(() => {
        frame = requestAnimationFrame(() => setPhase("shown"));
      });
      return () => cancelAnimationFrame(frame);
    }
    if (phase === "shown" && isHeld) return;
    const timer = window.setTimeout(
      () => (phase === "shown" ? setPhase("leaving") : removeToast(id)),
      phase === "shown" ? SHOW_MS : LEAVE_MS,
    );
    return () => window.clearTimeout(timer);
  }, [id, isHeld, phase]);

  return (
    <div
      className={`toast toast-${kind}${phase === "shown" ? " toast-show" : ""}`}
      // An error interrupts; anything else waits for the screen reader to finish.
      role={kind === "error" ? "alert" : "status"}
      onMouseEnter={() => setIsHeld(true)}
      onMouseLeave={() => setIsHeld(false)}
      onFocus={() => setIsHeld(true)}
      onBlur={() => setIsHeld(false)}
      onTransitionEnd={() => phase === "leaving" && removeToast(id)}
    >
      <span className="toast-icon">
        <Icon name={ICONS[kind]} />
      </span>
      <span className="toast-text">{text}</span>
      <button
        type="button"
        className="toast-close"
        aria-label="Dismiss notification"
        onClick={() => setPhase("leaving")}
      >
        <Icon name="times" />
      </button>
    </div>
  );
}
