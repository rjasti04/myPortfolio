import { Icon } from "@/components/Icon";
import { RESUME_FILENAME, RESUME_PDF } from "@/content/profile";

/** The PDF preview. Its frame is filled only while the dialog is open: most visitors never ask for the file. */
export default function ResumeDialog() {
  return (
    <div
      className="pdf-modal"
      id="resume-pdf-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="resume-pdf-modal-title"
      aria-hidden="true"
    >
      <div className="pdf-modal-panel">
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
            >
              <Icon name="times" />
            </button>
          </div>
        </div>
        <div className="pdf-modal-frame" id="resume-pdf-frame" />
      </div>
    </div>
  );
}
