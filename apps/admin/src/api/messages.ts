/**
 * The sentence a failed request shows, when the server's own answer is no sentence.
 *
 * The admin routes answer in words (`"The configured admin account cannot be changed."`),
 * so those are shown as sent, which React writes as text. These cover the rest.
 */
export const SENTENCES = {
  unreachable: "Couldn't reach the server. Check your connection and try again.",
  notRenewed: "Your session could not be renewed just now. Try again.",
  denied: "This account no longer has access.",
  notFound: "Not found. It may have been removed.",
  conflict: "This changed since it was loaded. Reload and try again.",
  invalid: "Some fields are not valid. Check the form and try again.",
  tooMany: "Too many requests. Wait a moment and try again.",
  failed: "Something went wrong. Try again.",
} as const;

/** The live page's line for a panel that did not load (`admin-ui.js`, `failureCard`). */
export const PANEL_FAILED = "Could not load this panel.";
