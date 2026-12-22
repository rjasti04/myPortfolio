import { Icon } from "@/components/Icon";

export function ContactForm() {
  return (
    <div className="contact-form-container">
      <div className="contact-form-header">
        <h2 className="contact-form-title">Send a message</h2>
        <p className="contact-form-note">Three fields, about a minute.</p>
      </div>
      <form
        className="contact-form premium-form"
        id="contact-form"
        action="https://formsubmit.co/inboxtorj@gmail.com"
        method="post"
        acceptCharset="UTF-8"
      >
        <input type="hidden" name="_subject" defaultValue="New portfolio message from rjasti.com" />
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
            <input type="text" id="contact-name" name="name" placeholder=" " autoComplete="name" required />
            <label className="form-label" htmlFor="contact-name">
              Name
            </label>
            <Icon name="user" className="input-icon" />
          </div>
        </div>
        <div className="form-group floating-label-group">
          <div className="input-wrapper">
            <input type="email" id="contact-email" name="email" placeholder=" " autoComplete="email" required />
            <label className="form-label" htmlFor="contact-email">
              Email
            </label>
            <Icon name="envelope" className="input-icon" />
          </div>
        </div>
        <div className="form-group floating-label-group">
          <div className="input-wrapper">
            <textarea
              id="contact-message"
              name="message"
              placeholder="What would you like to talk about?"
              rows={4}
              maxLength={1200}
              aria-describedby="contact-message-count"
              required
            />
            <label className="form-label" htmlFor="contact-message">
              Message
            </label>
          </div>
          <p className="form-counter" id="contact-message-count" data-max="1200">
            0 / 1200
          </p>
        </div>
        <button type="submit" className="btn contact-submit-btn">
          Send message
          <Icon name="paper-plane" />
        </button>
        <p id="contact-status" className="form-status" role="status" aria-live="polite" />
        <p className="contact-form-privacy">
          <Icon name="lock" />
          Goes straight to my inbox. No list, no newsletter.
          <a href="/privacy">Privacy note</a>
        </p>
      </form>
    </div>
  );
}
