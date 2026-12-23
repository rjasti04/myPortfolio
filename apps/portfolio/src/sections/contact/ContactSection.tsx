import { useRef } from "react";
import { Icon } from "@/components/Icon";
import { SectionLink } from "@/components/SectionLink";
import { CONTACT_EMAIL, CONTACT_PHONE, GITHUB_URL, LINKEDIN_URL } from "@/content/profile";
import { ContactForm } from "./ContactForm";
import { ContactPrompts } from "./ContactPrompts";
import { CopyButton, useCopy } from "./CopyButton";

const EMAIL = { text: CONTACT_EMAIL, noun: "address", done: "Email address copied.", event: "copy_email" } as const;
const PHONE = { text: CONTACT_PHONE, noun: "number", done: "Phone number copied.", event: "copy_phone" } as const;

export default function ContactSection() {
  const messageField = useRef<HTMLTextAreaElement>(null);
  const email = useCopy(EMAIL);
  const phone = useCopy(PHONE);

  return (
    <>
      <div className="item contact-section reveal">
        <div className="contact-layout">
          <div className="contact-text-content">
            <h1 className="contact-title">Let's talk.</h1>
            <p className="contact-description">Email, call, or send a message below, whichever is easiest.</p>
            <div className="contact-primary">
              <a href={`mailto:${CONTACT_EMAIL}`} className="contact-primary-link">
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
              <CopyButton id="copy-email-btn" label="Copy email address to clipboard" copying={email} />
              <a href={`tel:${CONTACT_PHONE}`} className="contact-primary-link">
                <span className="contact-channel-icon">
                  <Icon name="phone" />
                </span>
                <span className="contact-channel-text">
                  <span className="contact-channel-label">Call me</span>
                  <span className="contact-channel-value">(+1)&nbsp;980-216-8513</span>
                </span>
                <Icon name="chevron-right" className="contact-channel-go" />
              </a>
              <CopyButton id="copy-phone-btn" label="Copy phone number to clipboard" copying={phone} />
            </div>
            <span className="sr-only" id="copy-email-live" role="status" aria-live="polite">
              {email.spoken}
            </span>
            <span className="sr-only" id="copy-phone-live" role="status" aria-live="polite">
              {phone.spoken}
            </span>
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
            <ContactPrompts field={messageField} />
          </div>
          <ContactForm messageField={messageField} />
        </div>
      </div>
    </>
  );
}
