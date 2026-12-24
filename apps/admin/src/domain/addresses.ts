/**
 * Where each tab lives, and where the live page's addresses lead now (R12).
 *
 * The live page is one address with the tab in its fragment: `admin.html#users`, and
 * `#logs?service=httpd&level=ERROR` with Logs' filters after the name. Here each tab has a
 * path under `/admin/`, and Logs keeps its filters in the query.
 */
import { TABS, type Tab } from "./permissions";

export const tabPath = (tab: Tab): string => (tab === "overview" ? "/" : `/${tab}`);

/** The tab a path inside the app names, or null for one that names none. */
export function tabOf(pathname: string): Tab | null {
  const name = pathname.replace(/^\/+|\/+$/g, "") || "overview";
  return (TABS as readonly string[]).includes(name) ? (name as Tab) : null;
}

/** The live page's own file names, inside the app's folder or beside it. */
const PAGE_FILES = new Set(["/admin.html", "/index.html"]);

/**
 * Where an address inside the app leads now, or null for one that is right as it is.
 * `pathname` is the router's, without `/admin`.
 */
export function movedTo({ pathname, search, hash }: { pathname: string; search: string; hash: string }): string | null {
  const isPage = PAGE_FILES.has(pathname);
  if (pathname !== "/" && !isPage) return null;
  const [name = "", rest = ""] = hash.replace(/^#/, "").split(/\?(.*)/s);
  if ((TABS as readonly string[]).includes(name)) {
    const tab = name as Tab;
    // Only Logs keeps anything after its name: its filters.
    const query = tab === "logs" && rest ? `?${rest}` : search;
    return `${tabPath(tab)}${query}`;
  }
  return isPage ? `/${search}` : null;
}

/**
 * The address to show when the page opens outside its folder: `/admin` and `/admin.html`
 * are the live page's and lead into the app, with what follows them. Null inside it.
 */
export function intoApp({ pathname, search, hash }: { pathname: string; search: string; hash: string }): string | null {
  if (pathname === "/admin" || pathname === "/admin.html") return `/admin/${search}${hash}`;
  return null;
}
