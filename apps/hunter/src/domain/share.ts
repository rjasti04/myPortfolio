import type { LinkResult, NewLink } from "@/api/types";
import { hostOf } from "./jobs";
import { blockReasonLabel, statusLabel, statusNextStep } from "./labels";

/**
 * Job links that come from outside: the share target of the installed site, the
 * browser extension and the bookmarklet.
 *
 * Apps fill in a share target as they like, and some put the link in `text`. So the
 * first `https:` link counts, looked for in url, text and title.
 */
const FROM_SHARE = ["url", "text", "title"] as const;

/** The first https link in what was shared, or null. */
export function firstHttpsUrl(shared: { url?: string | null; text?: string | null; title?: string | null }) {
  for (const name of FROM_SHARE) {
    const text = shared[name]?.trim();
    const found =
      text && (/^https:\/{2}/i.test(text) ? text.split(/\s/)[0] : text.match(/https:\/{2}[^\s<>"']+/i)?.[0]);
    if (found && URL.canParse(found)) return new URL(found).href;
  }
  return null;
}

/** An absolute web address, or null. */
export function webUrl(value: unknown): URL | null {
  if (typeof value !== "string" || !URL.canParse(value)) return null;
  const url = new URL(value);
  return url.protocol === "https:" || url.protocol === "http:" ? url : null;
}

/** What an address shares: a link, "nothing" for a share without one, or null for no share. */
export function sharedLink(search: string): NewLink | "nothing" | null {
  const params = new URLSearchParams(search);
  if (!FROM_SHARE.some((name) => params.has(name))) return null;
  const title = params.get("title")?.trim();
  const text = params.get("text")?.trim();
  const url = firstHttpsUrl({ url: params.get("url"), text, title });
  if (!url) return "nothing";
  return {
    url,
    // The extension opens the share target too, and says so.
    via: params.get("source") === "extension" ? "extension" : "share_target",
    ...(title && { title: title.slice(0, 300) }),
    ...(text && { text: text.slice(0, 200_000) }),
  };
}

/** The same address without what was shared. */
export function withoutShare({ pathname, search, hash }: Pick<Location, "pathname" | "search" | "hash">): string {
  const params = new URLSearchParams(search);
  for (const name of [...FROM_SHARE, "source"]) params.delete(name);
  const rest = params.toString();
  return `${pathname}${rest ? `?${rest}` : ""}${hash}`;
}

/**
 * The link in a bookmarklet's message, or null when it is not to be believed. It has
 * to come from the window that opened this one, and name an address on that window's
 * own host: a page can hand over itself and nothing else.
 */
export function linkFromMessage(
  { source, origin, data }: Pick<MessageEvent<unknown>, "source" | "origin" | "data">,
  opener: unknown,
): NewLink | null {
  if (!opener || source !== opener || typeof data !== "object" || data === null) return null;
  const sent = data as Record<string, unknown>;
  const url = sent.type === "hunter-link" ? webUrl(sent.url) : null;
  if (!url || hostOf(origin) !== url.host) return null;
  const title = typeof sent.title === "string" ? sent.title.trim() : "";
  const text = typeof sent.text === "string" && sent.text.trim() ? sent.text : "";
  const apply = webUrl(sent.apply_href);
  return {
    url: url.href,
    via: "bookmarklet",
    ...(title && { title: title.slice(0, 300) }),
    ...(text && { text: text.slice(0, 200_000) }),
    ...(apply && { apply_href: apply.href }),
  };
}

/**
 * The bookmarklet. It opens Hunter and then sends the posting every half second, for
 * 20 seconds or until Hunter says that it has it: Hunter hears nothing before it has loaded.
 */
export function bookmarklet(page: string): string {
  const { origin } = new URL(page);
  const code =
    `(()=>{const o=${JSON.stringify(origin)};const w=window.open(${JSON.stringify(page)},"rj-hunter");if(!w)return;` +
    "const a=[...document.querySelectorAll('a[href]')].find(x=>/apply/i.test(x.textContent||''));" +
    "const m={type:'hunter-link',url:location.href,title:document.title.slice(0,300)," +
    "text:String(getSelection()).slice(0,20000),apply_href:a?a.href:null};" +
    "let n=0;const t=setInterval(()=>{if(++n>40)return clearInterval(t);try{w.postMessage(m,o)}catch(e){}},500);" +
    "addEventListener('message',e=>{if(e.origin===o&&e.data&&e.data.type==='hunter-ack')clearInterval(t)})})()";
  return `javascript:${encodeURIComponent(code)}`;
}

/** The job a link names. The server's answer has neither its title nor its host. */
export const linkName = ({ title, url }: NewLink): string => title?.trim() || `Job at ${hostOf(url) ?? "that site"}`;

/** What became of a link, in a sentence that names the job. */
export function describeLink({ created, status, block_reason }: LinkResult, name: string): string {
  const next = status === "needs_input" && block_reason ? blockReasonLabel(block_reason) : statusNextStep(status);
  const said = created ? `Added ${name}.` : `Already tracked: ${name}, ${statusLabel(status)}.`;
  return next ? `${said} Next: ${next}` : said;
}
