import { useEffect, useRef, useState } from "react";
import { Icon } from "@/components/Icon";
import { RESUME_FILENAME, RESUME_PDF } from "@/content/profile";
import { useDialog } from "@/lib/dialog";
import { closeResume, useResumeOpen } from "./resume";

/** The PDF preview. Its frame is filled only while the dialog is open: most visitors never ask for the file. */
export default function ResumeDialog() {
  const isOpen = useResumeOpen();
  const dialog = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  useDialog(dialog, isOpen, { onClose: closeResume, initialFocus: () => close.current, swipePanel: panel });
  return (
    <div
      ref={dialog}
      className={isOpen ? "pdf-modal active" : "pdf-modal"}
      id="resume-pdf-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="resume-pdf-modal-title"
      aria-hidden={!isOpen}
    >
      <div className="pdf-modal-panel" ref={panel}>
        <div className="pdf-modal-bar">
          <h2 className="pdf-modal-title" id="resume-pdf-modal-title">
            <Icon name="file-lines" />
            Rajeev Jasti's resume
          </h2>
          <div className="pdf-modal-actions">
            <a
              className="pdf-modal-action"
              id="resume-pdf-modal-tab"
              href={RESUME_PDF}
              target="_blank"
              rel="noopener noreferrer"
            >
              <Icon name="arrow-up-right-from-square" />
              Open in new tab
            </a>
            <a
              className="pdf-modal-action"
              href={RESUME_PDF}
              download={RESUME_FILENAME}
              target="_blank"
              rel="noopener noreferrer"
            >
              <Icon name="download" />
              Download PDF
            </a>
            <button
              type="button"
              className="pdf-modal-close"
              id="resume-pdf-modal-close"
              aria-label="Close resume preview"
              ref={close}
              onClick={closeResume}
            >
              <Icon name="times" />
            </button>
          </div>
        </div>
        <div className="pdf-modal-frame" id="resume-pdf-frame">
          {isOpen && <Preview />}
        </div>
      </div>
    </div>
  );
}

/** A blank panel is explained after this long. The file may still come. */
const SLOW_MS = 8000;

const STATUS = {
  loading: "Loading resume…",
  slow: "The preview is taking longer than usual.",
  error: "The resume preview could not be loaded.",
};

function Preview() {
  const [state, setState] = useState<keyof typeof STATUS | "ready">("loading");
  const frame = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    const timer = window.setTimeout(() => setState((now) => (now === "loading" ? "slow" : now)), SLOW_MS);
    // React has no `onError` for a frame.
    const onError = () => setState((now) => (now === "ready" ? now : "error"));
    const element = frame.current;
    element?.addEventListener("error", onError);
    return () => {
      window.clearTimeout(timer);
      element?.removeEventListener("error", onError);
    };
  }, []);
  return (
    <>
      {/* It covers the frame, so taking it away is all that showing the file needs. */}
      {state !== "ready" && (
        <div className="pdf-modal-status" data-state={state} role="status">
          {state === "error" ? <Icon name="triangle-exclamation" /> : <Icon name="circle-notch" className="fa-spin" />}
          <p className="pdf-modal-status-text">{STATUS[state]}</p>
          {state !== "loading" && (
            <a
              className="btn btn-outline pdf-modal-status-link"
              href={RESUME_PDF}
              target="_blank"
              rel="noopener noreferrer"
            >
              Open the PDF in a new tab
            </a>
          )}
        </div>
      )}
      <iframe
        ref={frame}
        className="pdf-modal-iframe"
        title="Resume of Rajeev Jasti"
        src={RESUME_PDF}
        onLoad={() => setState((now) => (now === "error" ? now : "ready"))}
      />
    </>
  );
}
