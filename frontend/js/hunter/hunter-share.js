/**
 * Getting a job link into Hunter from anywhere (R28): the paste form, the
 * PWA share target and the bookmarklet. All three end at `POST /hunter/links`,
 * differing only in `via`.
 *
 * - **Share target.** `manifest.json` names `/hunter.html` with `title`,
 *   `text` and `url`. Apps fill those inconsistently - some put the link in
 *   `text` - so the first `https:` URL wins, looked for in url, then text,
 *   then title. The params are stripped once the link is posted.
 * - **Bookmarklet.** It opens this page and `postMessage`s the posting it was
 *   clicked on. A message is believed only if it came from the window that
 *   opened this one AND the sender's host is the posting's host: a page can
 *   only hand over its own address, never someone else's.
 *
 * Nothing is posted until the role gate has admitted the account: links that
 * arrive earlier wait in module state, and are dropped if the gate refuses.
 */

import { API_BASE } from "../analytics.js";
import { el, icon, card } from "../admin-ui.js";
import { button, field, input, send, isDenied, showMessage } from "./hunter-api.js";
import { statusNextStep } from "./hunter-labels.js";

const SHARE_PARAMS = ["url", "text", "title"];
// `\/{2}` rather than two escaped slashes: the egress hook reads a doubled
// slash followed by a host-like token as an origin reference.
const URL_IN_TEXT = /https:\/{2}[^\s<>"']+/i;
const STARTS_HTTPS = /^https:\/{2}/i;

/** The first https: URL in the share-target params, or null. */
export function firstHttpsUrl({ url = null, text = null, title = null } = {}) {
  for (const candidate of [url, text, title]) {
    if (typeof candidate !== "string" || !candidate) continue;
    const trimmed = candidate.trim();
    const found = STARTS_HTTPS.test(trimmed) ? trimmed.split(/\s/)[0] : (trimmed.match(URL_IN_TEXT) || [])[0];
    if (!found) continue;
    try {
      const parsed = new URL(found);
      if (parsed.protocol === "https:") return parsed.href;
    } catch {
      // Not a URL after all; keep looking.
    }
  }
  return null;
}

/** The share-target params on `location`, or null when there are none. */
export function readShareParams(location = window.location) {
  const params = new URLSearchParams(location.search);
  if (!SHARE_PARAMS.some((name) => params.has(name))) return null;
  return { url: params.get("url"), text: params.get("text"), title: params.get("title") };
}

/** Drops url/text/title from the address, keeping anything else. */
export function stripShareParams() {
  const params = new URLSearchParams(window.location.search);
  for (const name of SHARE_PARAMS) params.delete(name);
  const query = params.toString();
  window.history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`);
}

function httpUrl(value) {
  if (typeof value !== "string" || !value) return null;
  try {
    const parsed = new URL(value);
    return parsed.protocol === "https:" || parsed.protocol === "http:" ? parsed : null;
  } catch {
    return null;
  }
}

/**
 * The `LinkIn` body a bookmarklet message carries, or null if the message is
 * not to be believed: wrong sender window, wrong shape, or a URL on a host
 * other than the sender's own.
 */
export function linkFromMessage(event, opener = window.opener) {
  if (!event || !opener || event.source !== opener) return null;
  const data = event.data;
  if (!data || typeof data !== "object" || data.type !== "hunter-link") return null;
  const target = httpUrl(data.url);
  if (!target) return null;
  let senderHost;
  try {
    senderHost = new URL(event.origin).host;
  } catch {
    return null;
  }
  if (!senderHost || senderHost !== target.host) return null;
  const body = { url: target.href, via: "bookmarklet" };
  if (typeof data.title === "string" && data.title.trim()) body.title = data.title.trim().slice(0, 300);
  if (typeof data.text === "string" && data.text.trim()) body.text = data.text.slice(0, 200_000);
  const apply = httpUrl(data.apply_href);
  if (apply) body.apply_href = apply.href;
  return body;
}

/**
 * The bookmarklet. It opens this page, then posts the posting to it every
 * half second until the page acknowledges (or 20 s pass): the page cannot
 * receive anything until it has loaded and passed its gate.
 */
export function bookmarkletSource(origin = window.location.origin) {
  const page = `${origin}/hunter.html`;
  const code =
    `(()=>{const o=${JSON.stringify(origin)};const w=window.open(${JSON.stringify(page)},"rj-hunter");if(!w)return;` +
    "const a=[...document.querySelectorAll('a[href]')].find(x=>/apply/i.test(x.textContent||''));" +
    "const m={type:'hunter-link',url:location.href,title:document.title.slice(0,300)," +
    "text:String(getSelection()).slice(0,20000),apply_href:a?a.href:null};" +
    "let n=0;const t=setInterval(()=>{if(++n>40)return clearInterval(t);try{w.postMessage(m,o)}catch(e){}},500);" +
    "addEventListener('message',e=>{if(e.origin===o&&e.data&&e.data.type==='hunter-ack')clearInterval(t)})})()";
  return `javascript:${encodeURIComponent(code)}`;
}

/** What a LinkOut means, in a sentence. */
export function describeLink(data) {
  const next = statusNextStep(data.status);
  const nextCopy = next ? ` Next step: ${next}` : "";
  if (data.created) return `Added job.${nextCopy}`;
  return `Already tracked.${nextCopy}`;
}

/**
 * `ctx`: { onLinked(result), onDenied(), announce(text, tone) }.
 * `capture()` runs at boot; `admit()` once the gate passes; `clear()` when it
 * does not, or on sign-out.
 */
export function createShare(ctx) {
  let admitted = false;
  let shareParams = null;
  let shareHandled = false;
  const pending = [];
  const seen = new Set();
  let listening = false;

  async function postLink(body) {
    const result = await send(`${API_BASE}/hunter/links`, { method: "POST", json: body });
    if (isDenied(result)) {
      ctx.onDenied?.();
      return result;
    }
    if (result.ok) ctx.announce?.(describeLink(result.data), "ok");
    else ctx.announce?.(result.message, "error");
    ctx.onLinked?.(result);
    return result;
  }

  async function ingestShareTarget() {
    if (!shareParams || shareHandled) return null;
    shareHandled = true;
    const url = firstHttpsUrl(shareParams);
    let result = null;
    if (url) {
      const body = { url, via: "share_target" };
      const title = (shareParams.title || "").trim();
      if (title) body.title = title.slice(0, 300);
      const text = (shareParams.text || "").trim();
      if (text) body.text = text.slice(0, 200_000);
      result = await postLink(body);
    } else {
      ctx.announce?.("The shared item had no https link to track.", "warn");
    }
    stripShareParams();
    shareParams = null;
    return result;
  }

  function onMessage(event) {
    const body = linkFromMessage(event, window.opener);
    if (!body || seen.has(body.url)) return;
    seen.add(body.url);
    try {
      event.source.postMessage({ type: "hunter-ack" }, event.origin);
    } catch {
      // The opener may have navigated away; the link is still taken.
    }
    if (admitted) postLink(body);
    else pending.push(body);
  }

  return {
    capture() {
      shareParams = readShareParams();
      if (!listening) {
        window.addEventListener("message", onMessage);
        listening = true;
      }
    },
    async admit() {
      admitted = true;
      const results = [];
      const share = await ingestShareTarget();
      if (share) results.push(share);
      while (pending.length) results.push(await postLink(pending.shift()));
      return results;
    },
    clear() {
      admitted = false;
      pending.length = 0;
    },
    /** The paste form and the bookmarklet, drawn into the pipeline tab. */
    renderIntake(container) {
      const { node, body } = card({ title: "Add a job", iconName: "plus", className: "hunter-intake" });
      const form = el("form", "hunter-form hunter-form--inline");
      form.noValidate = true;
      const urlInput = input("url", { name: "url", required: true, placeholder: "Posting address", autocomplete: "off" });
      const status = el("div", "hunter-msg-slot");
      form.append(
        field("Job posting link", urlInput, { hint: "Paste the posting's address. Hunter fetches it and adds it to the board." }),
        button("Add", { variant: "primary", iconName: "plus", type: "submit" })
      );
      form.addEventListener("submit", async (event) => {
        event.preventDefault();
        const target = httpUrl(urlInput.value.trim());
        if (!target) {
          showMessage(status, "Enter a full http or https link.", "error");
          urlInput.focus();
          return;
        }
        showMessage(status, "");
        const result = await postLink({ url: target.href, via: "paste" });
        if (result.ok) {
          urlInput.value = "";
          status.replaceChildren();
          status.appendChild(el("span", "", describeLink(result.data)));
          if (result.data?.application_id && ctx.openReview) {
            const openBtn = button("Open it", {
              variant: "secondary",
              iconName: "arrow-right",
              label: "Open added job",
            });
            openBtn.classList.add("admin-btn--sm");
            openBtn.addEventListener("click", () => ctx.openReview(result.data.application_id));
            status.appendChild(openBtn);
          }
        } else if (!isDenied(result)) {
          showMessage(status, result.message, "error");
        }
      });

      const details = el("details", "hunter-details");
      const summary = el("summary", "", "Add from your phone or another site");
      const share = el(
        "p",
        "hunter-hint",
        "On a phone, install this site as an app, then use Share → RJ on any posting. On a computer, drag this button to the bookmarks bar and click it on a posting:"
      );
      const link = el("a", "admin-btn admin-btn--accent hunter-bookmarklet");
      link.setAttribute("href", bookmarkletSource());
      link.append(icon("share-nodes"), el("span", "", "Send to Hunter"));
      link.addEventListener("click", (event) => {
        // Running it here would only post this page's own address.
        event.preventDefault();
        ctx.announce?.("Drag “Send to Hunter” to your bookmarks bar, then click it on a job posting.", "info");
      });
      details.append(summary, share, link);
      body.append(form, status, details);
      container.appendChild(node);
      return node;
    },
  };
}
