/**
 * Inbox's rules without React, ported from `frontend/js/admin-inbox.js`: what visitors sent
 * through the contact form, 50 a page, and the reply link. Admin only: the server asks the
 * same (`require_admin` on every `/admin/contact` route).
 *
 * Every field was typed by an anonymous visitor. The one attribute built from one is the
 * reply link's `href`: its scheme is fixed and the address and subject are percent-encoded,
 * so no value can change the scheme or add a header.
 */

/** What became of the email that told the owner. The message is stored whichever it is. */
export type ContactStatus = "sent" | "pending" | "failed";

/** `ContactMessageOut` (`server/schemas/contact.py`). */
export interface ContactMessage {
  id: string;
  name: string;
  email: string;
  message: string;
  status: ContactStatus;
  created_at: string;
  delivered_at: string | null;
  archived_at: string | null;
}

/** `ContactMessageList`. */
export interface ContactMessageList {
  total: number;
  items: ContactMessage[];
}

export const PAGE_SIZE = 50;
export const PREVIEW_CHARS = 90;
export const REPLY_SUBJECT = "Re: your message on rjasti.com";

/** `mailto:` plus the encoded address, so the href's scheme is never the data's. */
export const replyHref = (email: unknown): string =>
  `mailto:${encodeURIComponent(String(email))}?subject=${encodeURIComponent(REPLY_SUBJECT)}`;

/** The route for one page, its query in the live module's order. */
export function inboxPath({ includeArchived, offset }: { includeArchived: boolean; offset: number }): string {
  const params = new URLSearchParams({
    include_archived: String(includeArchived),
    limit: String(PAGE_SIZE),
    offset: String(offset),
  });
  return `/admin/contact?${params}`;
}

/** The first 90 characters, trimmed, and an ellipsis when there was more. */
export function preview(message: unknown): string {
  const text = String(message ?? "");
  return text.length > PREVIEW_CHARS ? `${text.slice(0, PREVIEW_CHARS).trimEnd()}…` : text;
}

/** Who sent it, as the row's title names them. */
export const senderName = (message: Pick<ContactMessage, "name">): string => message.name || "No name given";

/** "Ada Visitor (ada@example.com)", or the address alone: the delete question's words. */
export const senderOf = (message: Pick<ContactMessage, "name" | "email">): string =>
  message.name ? `${message.name} (${message.email})` : message.email;

/**
 * Archiving or deleting the last message of a later page empties it, and an empty page has
 * no pager to step back with: the offset of the last page that has any, or null to stay.
 */
export function lastFullOffset(list: ContactMessageList, offset: number): number | null {
  const total = Number(list.total) || 0;
  if (list.items?.length || offset <= 0 || total <= 0 || offset < total) return null;
  return Math.floor((total - 1) / PAGE_SIZE) * PAGE_SIZE;
}

/** The live module's sentences, word for word: each toast's, and the panel's. */
export const INBOX_WORDS = {
  title: (isArchivedShown: boolean) => (isArchivedShown ? "Contact messages, with archived" : "Contact messages"),
  empty: (isArchivedShown: boolean) => (isArchivedShown ? "No contact messages yet." : "No messages in the inbox."),
  archived: "Message archived.",
  restored: "Message moved back to the inbox.",
  deleted: "Message deleted.",
  archiveFailed: "Could not archive the message. Try again.",
  restoreFailed: "Could not restore the message. Try again.",
  deleteFailed: "Could not delete the message. Try again.",
} as const;
