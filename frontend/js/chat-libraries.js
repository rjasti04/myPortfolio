/**
 * The chat's sanitizer and markdown parser (frontend/vendor/), fetched with the
 * chat instead of with the page.
 *
 * Its own module because it decides whether a reply can be sanitised, so a
 * change here gets a security review; main.js, which calls it, needs none.
 */

/* Runs one of the vendored classic scripts, which leave a global behind.
   Settles either way: chat.js shows a reply as plain text without them. */
function loadVendorScript(src, globalName) {
  if (globalName in window) return Promise.resolve();
  return new Promise((resolve) => {
    const script = document.createElement("script");
    script.src = src;
    script.addEventListener("load", resolve, { once: true });
    script.addEventListener(
      "error",
      () => {
        script.remove();
        console.warn(`${src} failed to load: chat replies will be plain text`);
        resolve();
      },
      { once: true },
    );
    document.head.append(script);
  });
}

/** Settles, never rejects, once each has loaded or failed. */
export function loadChatLibraries() {
  return Promise.all([
    loadVendorScript("vendor/purify.min.js", "DOMPurify"),
    loadVendorScript("vendor/marked.min.js", "marked"),
  ]);
}
