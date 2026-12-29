/* Stylesheets that most visits never need are linked from index.html with
   `disabled`: a browser does not fetch such a link until the attribute comes
   off. This takes it off and says when the rules are in place. */

const DEFAULT_TIMEOUT_MS = 4000;

/**
 * Switches on a `disabled` stylesheet link.
 *
 * Resolves `true` once its rules apply, `false` when it failed or had not
 * reported back by `timeoutMs`; it never rejects. A failed link is switched
 * off again, so a later call fetches it again. A slow one is left on: it may
 * still arrive, and a later call waits for the same download. If it fails after
 * all, it is switched off like any other.
 */
export function enableStylesheet(link, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  if (!link) return Promise.resolve(false);

  return new Promise((resolve) => {
    const settle = (ready) => {
      clearTimeout(timer);
      // Still listening after a timeout: the answer may yet be a failure.
      link.removeEventListener("load", onLoad);
      link.removeEventListener("error", onError);
      resolve(ready);
    };
    const onLoad = () => {
      if (link.sheet) link.sheet.disabled = false;
      settle(true);
    };
    const onError = () => {
      link.setAttribute("disabled", "");
      settle(false);
    };
    const timer = setTimeout(() => resolve(false), timeoutMs);
    link.addEventListener("load", onLoad);
    link.addEventListener("error", onError);

    link.removeAttribute("disabled");
    link.disabled = false;
    // Already here: from an earlier call, or in a browser that fetched the
    // sheet despite `disabled`. Neither fires a load event.
    if (link.sheet) onLoad();
  });
}

const sections = {};
const reported = new WeakSet();

/** A section's file failed: told once, since pointing at a link asks again too. */
function reportMissing({ currentTarget: link }) {
  if (navigator.onLine === false || reported.has(link)) return;
  reported.add(link);
  window.dispatchEvent(new Event("rj:stale-build"));
}

/**
 * Switches on `<name>.css`, for a section styles.css keeps unseen until then
 * (`.activity-styled`, `.chat-styled`). The section shows either way: without
 * its styles is better than not at all. A failed file is fetched again the
 * next time it is asked for, and reported once as a stale build: a deploy removes
 * the old one from under an open tab (main.js, loadLazyModule).
 */
export function loadSectionStyles(name) {
  const link = document.getElementById(`${name}-css`);
  link?.addEventListener("error", reportMissing);
  sections[name] ??= enableStylesheet(link).then((ready) => {
    // The new styles have to be in effect while transitions are still held off.
    void document.body?.offsetHeight;
    document.documentElement.classList.add(`${name}-styled`);
    if (!ready) sections[name] = null;
    return ready;
  });
  return sections[name];
}
