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
 * still arrive, and a later call waits for the same download.
 */
export function enableStylesheet(link, { timeoutMs = DEFAULT_TIMEOUT_MS } = {}) {
  if (!link) return Promise.resolve(false);

  return new Promise((resolve) => {
    const settle = (ready) => {
      clearTimeout(timer);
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
    const timer = setTimeout(() => settle(false), timeoutMs);
    link.addEventListener("load", onLoad);
    link.addEventListener("error", onError);

    link.removeAttribute("disabled");
    link.disabled = false;
    // Already here: from an earlier call, or in a browser that fetched the
    // sheet despite `disabled`. Neither fires a load event.
    if (link.sheet) onLoad();
  });
}
