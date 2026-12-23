import { type FormEvent, type ReactNode, type RefObject, useEffect, useState } from "react";
import { showToast } from "@/app/toasts";
import { Icon } from "@/components/Icon";
import { CONTACT_EMAIL } from "@/content/profile";
import { useIsHydrated } from "@/lib/hydrated";
import { trackEvent } from "@/lib/track";
import { throwConfetti } from "./confetti";
import { fillField } from "./ContactPrompts";
import { type Failure, SendError, sendMessage, SUBJECT, type Transport } from "./send";

const MAX_LENGTH = 1200;
const NEARLY_FULL = 0.9 * MAX_LENGTH;
const FIELDS = ["contact-name", "contact-email", "contact-message"];
type Field = HTMLInputElement | HTMLTextAreaElement;

/** For each failure, the line that stays under the form and the one that passes in a toast. */
const FAILURES: Record<Failure, { status: string; toast: string }> = {
  timeout: {
    status:
      "That took longer than expected. Your message may still have arrived. Check your inbox before you resend, or email me directly.",
    toast: "Sending timed out. Check your inbox before you resend.",
  },
  rate_limited: {
    status: "Too many messages. Wait a few minutes, then send again, or email me directly.",
    toast: "Too many messages. Wait a few minutes, then send again.",
  },
  rejected: {
    status: "Check your name, email and message, then send again.",
    toast: "Check your name, email and message.",
  },
  network: {
    status: `Your message didn't send. Try again, or email ${CONTACT_EMAIL}.`,
    toast: "Your message didn't send. Try again.",
  },
};
const OFFLINE = "You're offline. Reconnect and try again.";

export function ContactForm({ messageField }: { messageField: RefObject<HTMLTextAreaElement | null> }) {
  const isHydrated = useIsHydrated();
  /** What is wrong with each field, in the browser's words. */
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [status, setStatus] = useState<{ state: "success" | "error"; text: string } | null>(null);
  const [isSending, setIsSending] = useState(false);
  const [length, setLength] = useState(0);

  // The browser may have filled the form in, or the visitor, before this ran.
  useEffect(() => setLength(messageField.current?.value.length ?? 0), [messageField]);

  function propsOf(id: string, description?: string) {
    const isWrong = Boolean(errors[id]);
    return {
      id,
      required: true,
      "aria-invalid": isWrong || undefined,
      "aria-describedby": [description, isWrong && `${id}-error`].filter(Boolean).join(" ") || undefined,
      onBlur: ({ currentTarget }: { currentTarget: Field }) =>
        setErrors((before) => ({ ...before, [id]: currentTarget.validationMessage })),
      // While typing, an error can only go away.
      onInput: ({ currentTarget }: { currentTarget: Field }) => {
        if (isWrong && !currentTarget.validationMessage) setErrors((before) => ({ ...before, [id]: "" }));
      },
    };
  }

  /** Not in the prerendered page: without JavaScript the browser says it itself. */
  const errorOf = (id: string): ReactNode =>
    isHydrated && (
      <span
        id={`${id}-error`}
        className="form-error-message"
        role="alert"
        data-active={Boolean(errors[id]) || undefined}
      >
        {errors[id]}
      </span>
    );

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = FIELDS.map((id) => form.elements.namedItem(id) as Field);
    setErrors(Object.fromEntries(fields.map((field) => [field.id, field.validationMessage])));
    const firstWrong = fields.find((field) => field.validationMessage);
    if (firstWrong) {
      firstWrong.focus();
      setStatus({ state: "error", text: "Fix the highlighted fields, then send again." });
      return;
    }
    if (!navigator.onLine) {
      setStatus({ state: "error", text: OFFLINE });
      showToast(OFFLINE, "error");
      return;
    }

    const written = new FormData(form);
    const read = (name: string) => String(written.get(name) ?? "");
    let transport: Transport;
    setIsSending(true);
    try {
      transport = await sendMessage({
        name: read("name").trim(),
        email: read("email").trim(),
        message: read("message").trim(),
        _honey: read("_honey"),
      });
    } catch (error) {
      console.error(error);
      const reason = error instanceof SendError ? error.failure : "network";
      trackEvent("contact_submission", { success: false, native_fallback: false, reason });
      setStatus({ state: "error", text: FAILURES[reason].status });
      showToast(FAILURES[reason].toast, "error");
      return;
    } finally {
      setIsSending(false);
    }

    form.reset();
    setErrors({});
    // A reset says nothing to the counter and the openers.
    if (messageField.current) fillField(messageField.current, "");
    trackEvent("contact_submission", { success: true, native_fallback: false, transport });
    setStatus({ state: "success", text: "Message sent. Thanks for reaching out." });
    showToast("Message sent.", "success");
    throwConfetti();
  }

  return (
    <div className="contact-form-container">
      <div className="contact-form-header">
        <h2 className="contact-form-title">Send a message</h2>
        <p className="contact-form-note">Three fields, about a minute.</p>
      </div>
      <form
        className="contact-form premium-form"
        id="contact-form"
        action={`https://formsubmit.co/${CONTACT_EMAIL}`}
        method="post"
        acceptCharset="UTF-8"
        // The browser's own check would stop the submit before the errors here could show.
        noValidate={isHydrated}
        aria-busy={isSending || undefined}
        onInput={() => setStatus(null)}
        onSubmit={(event) => void submit(event)}
      >
        <input type="hidden" name="_subject" defaultValue={SUBJECT} />
        <input
          type="text"
          name="_honey"
          className="form-honeypot"
          tabIndex={-1}
          autoComplete="off"
          aria-hidden="true"
        />
        <div className="form-group floating-label-group">
          <div className="input-wrapper">
            <input type="text" name="name" placeholder=" " autoComplete="name" {...propsOf("contact-name")} />
            <label className="form-label" htmlFor="contact-name">
              Name
            </label>
            <Icon name="user" className="input-icon" />
            {errorOf("contact-name")}
          </div>
        </div>
        <div className="form-group floating-label-group">
          <div className="input-wrapper">
            <input type="email" name="email" placeholder=" " autoComplete="email" {...propsOf("contact-email")} />
            <label className="form-label" htmlFor="contact-email">
              Email
            </label>
            <Icon name="envelope" className="input-icon" />
            {errorOf("contact-email")}
          </div>
        </div>
        <div
          className="form-group floating-label-group"
          onInput={() => setLength(messageField.current?.value.length ?? 0)}
        >
          <div className="input-wrapper">
            <textarea
              ref={messageField}
              name="message"
              placeholder="What would you like to talk about?"
              rows={4}
              maxLength={MAX_LENGTH}
              {...propsOf("contact-message", "contact-message-count")}
            />
            <label className="form-label" htmlFor="contact-message">
              Message
            </label>
            {errorOf("contact-message")}
          </div>
          <p
            className="form-counter"
            id="contact-message-count"
            data-max={MAX_LENGTH}
            data-state={length >= NEARLY_FULL ? "limit" : undefined}
          >
            {`${length} / ${MAX_LENGTH}`}
          </p>
        </div>
        <button type="submit" className="btn contact-submit-btn" disabled={isSending}>
          {isSending ? (
            <>
              <Icon name="spinner" className="fa-spin" /> Sending…
            </>
          ) : (
            <>
              Send message
              <Icon name="paper-plane" />
            </>
          )}
        </button>
        <p id="contact-status" className="form-status" role="status" aria-live="polite" data-state={status?.state}>
          {status?.text}
        </p>
        <p className="contact-form-privacy">
          <Icon name="lock" />
          Goes straight to my inbox. No list, no newsletter.
          <a href="/privacy">Privacy note</a>
        </p>
      </form>
    </div>
  );
}
