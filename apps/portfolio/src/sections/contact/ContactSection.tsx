import { Icon } from "@/components/Icon";
import { SectionLink } from "@/components/SectionLink";
import { GITHUB_URL, LINKEDIN_URL } from "@/content/profile";
import { CONTACT_PROMPTS } from "@/content/prompts";
import { ContactForm } from "./ContactForm";

export default function ContactSection() {
  return (
    <>
      <div className="item contact-section reveal">
        <div className="contact-layout">
          <div className="contact-text-content">
            <h1 className="contact-title">Let's talk.</h1>
            <p className="contact-description">Email, call, or send a message below, whichever is easiest.</p>
            <div className="contact-primary">
              <a href="mailto:inboxtorj@gmail.com" className="contact-primary-link">
                <span className="contact-channel-icon">
                  <Icon name="envelope" />
                </span>
                <span className="contact-channel-text">
                  <span className="contact-channel-label">Email me</span>
                  <span className="contact-channel-value">
                    inboxtorj@
                    <wbr />
                    gmail.com
                  </span>
                </span>
                <Icon name="arrow-up-right-from-square" className="contact-channel-go" />
              </a>
              <button
                type="button"
                className="contact-copy-btn"
                id="copy-email-btn"
                aria-label="Copy email address to clipboard"
              >
                <Icon name="copy" />
                <span className="contact-method-value">Copy</span>
              </button>
              <a href="tel:+19802168513" className="contact-primary-link">
                <span className="contact-channel-icon">
                  <Icon name="phone" />
                </span>
                <span className="contact-channel-text">
                  <span className="contact-channel-label">Call me</span>
                  <span className="contact-channel-value">(+1)&nbsp;980-216-8513</span>
                </span>
                <Icon name="chevron-right" className="contact-channel-go" />
              </a>
              <button
                type="button"
                className="contact-copy-btn"
                id="copy-phone-btn"
                aria-label="Copy phone number to clipboard"
              >
                <Icon name="copy" />
                <span className="contact-method-value">Copy</span>
              </button>
            </div>
            <span className="sr-only" id="copy-email-live" role="status" aria-live="polite" />
            <span className="sr-only" id="copy-phone-live" role="status" aria-live="polite" />
            <ul className="contact-links">
              <li>
                <a href={LINKEDIN_URL} target="_blank" rel="noopener noreferrer" className="contact-link">
                  <Icon name="linkedin-in" set="fab" />
                  <span>LinkedIn</span>
                </a>
              </li>
              <li>
                <a href={GITHUB_URL} target="_blank" rel="noopener noreferrer" className="contact-link">
                  <Icon name="github" set="fab" />
                  <span>GitHub</span>
                </a>
              </li>
              <li>
                <SectionLink to="resume" className="contact-link nav-cta">
                  <Icon name="file-lines" />
                  <span>Experience</span>
                </SectionLink>
              </li>
            </ul>
            <div className="contact-prompts js-only" id="contact-prompts">
              <p className="contact-prompts-label" id="contact-prompts-label">
                Pick a topic to start your message.
              </p>
              <div className="contact-prompt-row" role="group" aria-labelledby="contact-prompts-label">
                {CONTACT_PROMPTS.map(({ icon, label, prompt }) => (
                  <button key={label} type="button" className="contact-prompt" data-prompt={prompt}>
                    <Icon name={icon} />
                    {label}
                  </button>
                ))}
              </div>
            </div>
          </div>
          <ContactForm />
        </div>
      </div>
    </>
  );
}
