/**
 * Sends the browser to a mailbox provider's sign-in, which comes back to Hunter with `?mail=`.
 * On its own, so that a test can see where it would have gone.
 */
export const leaveFor = (url: string): void => window.location.assign(url);
