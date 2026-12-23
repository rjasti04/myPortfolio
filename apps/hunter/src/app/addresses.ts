/** Hunter was one page with a tab per fragment. Those addresses are in bookmarks and in mail. */
const TABS: Record<string, string> = {
  "#dashboard": "/insights",
  "#resumes": "/resumes",
  "#profile": "/profile",
  "#answers": "/answers",
  "#searches": "/searches",
  "#mail": "/email",
  "#vault": "/vault",
};

/** Where an old address leads now, or null for one that is right as it is. */
export function movedTo({ pathname, search, hash }: { pathname: string; search: string; hash: string }): string | null {
  if (pathname !== "/") return null;
  // A mailbox sign-in comes back with its result.
  if (new URLSearchParams(search).has("mail")) return `/email${search}`;
  const page = TABS[hash];
  return page ? `${page}${search}` : null;
}
