import { type RefObject, useEffect, useState } from "react";
import { showToast } from "@/app/toasts";
import { Icon } from "@/components/Icon";
import { CONTACT_PROMPTS, type IconPrompt } from "@/content/prompts";
import { useIsHydrated } from "@/lib/hydrated";
import { trackEvent } from "@/lib/track";

/** A script that changes a field has to say so. The form listens for it as it does for typing. */
export function fillField(field: HTMLTextAreaElement, text: string): void {
  field.value = text;
  field.dispatchEvent(new Event("input", { bubbles: true }));
}

/**
 * Openers for the message, so that the visitor continues a sentence instead of
 * starting one. An opener replaces another opener or an empty field, never
 * words the visitor wrote.
 */
export function ContactPrompts({ field }: { field: RefObject<HTMLTextAreaElement | null> }) {
  const isHydrated = useIsHydrated();
  /** The opener that is in the field, unedited. */
  const [opener, setOpener] = useState("");

  useEffect(() => {
    const message = field.current;
    const onInput = () => setOpener((current) => (current === message?.value ? current : ""));
    message?.addEventListener("input", onInput);
    return () => message?.removeEventListener("input", onInput);
  }, [field]);

  function choose({ label, prompt }: IconPrompt) {
    const message = field.current;
    if (!message) return;
    const isUnedited = message.value === opener;
    if (isUnedited && opener === prompt) {
      fillField(message, "");
      message.focus();
      return;
    }
    if (message.value.trim() && !isUnedited) {
      message.focus();
      message.setSelectionRange(message.value.length, message.value.length);
      showToast("Your draft is still here.", "info");
      return;
    }
    setOpener(prompt);
    fillField(message, prompt);
    message.focus();
    message.setSelectionRange(prompt.length, prompt.length);
    trackEvent("contact_prompt", { topic: label });
  }

  return (
    <div className="contact-prompts js-only" id="contact-prompts">
      <p className="contact-prompts-label" id="contact-prompts-label">
        Pick a topic to start your message.
      </p>
      <div className="contact-prompt-row" role="group" aria-labelledby="contact-prompts-label">
        {CONTACT_PROMPTS.map((choice) => (
          <button
            key={choice.label}
            type="button"
            className="contact-prompt"
            data-prompt={choice.prompt}
            aria-pressed={isHydrated ? choice.prompt === opener : undefined}
            onClick={() => choose(choice)}
          >
            <Icon name={choice.icon} />
            {choice.label}
          </button>
        ))}
      </div>
    </div>
  );
}
