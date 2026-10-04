/**
 * Hunter Share-Target and Bookmarklet Ingest Handler (R28).
 *
 * Manifest share_target: GET /hunter.html?title=...&text=...&url=...
 * Ingests the first https:// URL found.
 * Bookmarklet postMessage: accepted only from window.opener with matching host.
 */

const HTTPS_URL_REGEX = /https:\/\/[^\s<>"']+/i;

export function extractFirstHttpsUrl(...inputs) {
  for (const input of inputs) {
    if (!input || typeof input !== "string") continue;
    const match = input.match(HTTPS_URL_REGEX);
    if (match) {
      let raw = match[0].replace(/[.,;:!?)]+$/, "");
      try {
        const parsed = new URL(raw);
        if (parsed.protocol === "https:") {
          return parsed.href;
        }
      } catch {
        // Continue searching
      }
    }
  }
  return null;
}

export function parseShareParams(searchString) {
  const params = new URLSearchParams(searchString);
  const urlParam = params.get("url") || "";
  const textParam = params.get("text") || "";
  const titleParam = params.get("title") || "";

  return {
    url: extractFirstHttpsUrl(urlParam, textParam, titleParam),
    rawTitle: titleParam,
    rawText: textParam,
  };
}

export function handleBookmarkletMessage(event, currentHost, onUrlReceived) {
  // Validate sender: MUST be window.opener with matching host (R28)
  if (!event.source || event.source !== window.opener) {
    return false;
  }

  let eventHost = "";
  try {
    eventHost = new URL(event.origin).host;
  } catch {
    return false;
  }

  if (eventHost !== currentHost) {
    return false;
  }

  const data = event.data;
  if (!data || typeof data !== "object") return false;

  const url = extractFirstHttpsUrl(data.url, data.text, data.title);
  if (url && typeof onUrlReceived === "function") {
    onUrlReceived(url);
    return true;
  }
  return false;
}
