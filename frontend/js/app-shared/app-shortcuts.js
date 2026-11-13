/**
 * Keyboard shortcuts and the sheet that documents them, shared by the apps.
 *
 * /diff bound `j`/`k` to step through changes and guarded correctly against
 * text fields and modifier keys - and nothing told anyone it existed. No other
 * app had a document-level shortcut at all, and none of the seven had a `?`
 * sheet, so /diff's own bindings were undiscoverable too. For a shelf whose
 * audience is developers that was the cheapest credibility left on the table.
 *
 * The sheet is GENERATED from the table that does the binding, not written by
 * hand beside it. A hand-written sheet is a second source of truth that starts
 * drifting the first time a shortcut is renamed, and a shortcuts sheet that
 * lies is worse than none.
 *
 * Per-app extras register through the same table, so /diff's `j`/`k` appear in
 * its sheet and nowhere else.
 */

/** Shortcuts every app gets. `?` is last so it reads as the way out of itself. */
function baseShortcuts({ focusPrimary, tabs }) {
  const list = [];

  if (focusPrimary) {
    list.push({
      keys: ["/"],
      label: "Focus the main input",
      run: (event) => {
        const target = document.querySelector(focusPrimary);
        // Only when the input can actually take focus: on another tab it sits
        // in a hidden panel, and claiming the key there swallowed the "/"
        // and moved focus nowhere.
        if (!target || target.disabled || target.closest("[hidden]")) return false;
        // preventDefault, or the "/" lands in the field it just focused -
        // which is how Firefox's quick-find used to eat this shortcut.
        event.preventDefault();
        target.focus();
        if (typeof target.select === "function") target.select();
        return true;
      },
    });
  }

  if (tabs) {
    list.push({
      keys: ["1", "…"],
      label: "Switch tab",
      match: (event) => /^[1-9]$/.test(event.key),
      run: (event) => {
        const buttons = Array.from(document.querySelectorAll(tabs));
        const target = buttons[Number(event.key) - 1];
        if (!target) return false;
        target.click();
        target.focus();
        return true;
      },
    });
  }

  return list;
}

/**
 * True when a keystroke belongs to whatever the visitor is typing in, or
 * carries a modifier. The same guard /diff already applied, in one place.
 */
function isTypingContext(event) {
  if (event.metaKey || event.ctrlKey || event.altKey) return true;
  const el = event.target;
  const tag = el?.tagName;
  if (tag === "TEXTAREA" || tag === "INPUT" || tag === "SELECT") return true;
  return Boolean(el?.isContentEditable);
}

const instancesByDoc = new WeakMap();
const boundTriggers = new WeakSet();

function findTriggerContainer(doc) {
  const headerActions = doc.querySelector(".header-actions");
  if (headerActions) return { container: headerActions, isMasthead: false };
  const mastheadActions = doc.querySelector("#masthead-actions");
  if (mastheadActions) return { container: mastheadActions, isMasthead: true };
  return null;
}

function injectTriggerButton(doc) {
  const existing = doc.getElementById("shortcuts-trigger-btn");
  if (existing) return existing;

  const target = findTriggerContainer(doc);
  if (!target) return null;

  const { container, isMasthead } = target;
  const button = doc.createElement("button");
  button.type = "button";
  button.id = "shortcuts-trigger-btn";
  button.className = isMasthead
    ? "btn btn--icon shortcuts-trigger"
    : "action-btn action-btn-icon shortcuts-trigger";
  button.setAttribute("aria-label", "Keyboard shortcuts (?)");
  button.setAttribute("aria-keyshortcuts", "?");
  button.setAttribute("title", "Keyboard shortcuts (?)");

  const keycap = doc.createElement("kbd");
  keycap.className = "kbd";
  keycap.setAttribute("aria-hidden", "true");
  keycap.textContent = "?";
  button.appendChild(keycap);

  const themeToggle = container.querySelector("#theme-toggle-btn");
  if (themeToggle) {
    container.insertBefore(button, themeToggle);
  } else if (isMasthead) {
    // Keep /arcade's .app-switcher / .back-btn at the trailing edge so its
    // right-aligned popover stays anchored next to the viewport edge.
    const trailingAction = container.querySelector(".app-switcher, .back-btn");
    container.insertBefore(button, trailingAction || null);
  } else {
    container.appendChild(button);
  }

  return button;
}

/**
 * Bind the shortcuts and build the sheet.
 *
 * @param {object} options
 * @param {string} [options.focusPrimary] - selector for the app's main input
 * @param {string} [options.tabs] - selector for the tab buttons, in order
 * @param {Array<{keys: string[], label: string, match?: Function, run?: Function}>}
 *   [options.extra] - per-app bindings, listed in the sheet alongside the rest.
 *   An entry with no `run` is documentation only: it appears in the sheet and
 *   binds nothing, which is how a key the app itself owns gets listed without
 *   two handlers fighting over it.
 * @param {() => boolean} [options.suppress] - true while this module should
 *   keep its hands off the keyboard entirely. /arcade passes one for the time
 *   a game is on screen: Escape belongs to the game then, and a sheet that
 *   also answered it would pause the run on the way out.
 * @param {Document} [options.doc]
 * @returns {{ open: () => void, close: () => void, shortcuts: Array }}
 */
export function initAppShortcuts({
  focusPrimary,
  tabs,
  extra = [],
  suppress,
  doc = document,
} = {}) {
  const cached = instancesByDoc.get(doc);
  if (cached && doc.getElementById("shortcuts-sheet")?.isConnected) {
    cached.ensureTrigger();
    return cached.api;
  }

  const shortcuts = [...baseShortcuts({ focusPrimary, tabs }), ...extra];

  const sheet = buildSheet(doc, shortcuts);
  doc.body.appendChild(sheet.root);

  function syncTriggerExpanded(expanded) {
    const trigger = doc.getElementById("shortcuts-trigger-btn");
    if (trigger) trigger.setAttribute("aria-expanded", String(expanded));
  }

  function close() {
    if (sheet.root.hidden) return;
    sheet.root.hidden = true;
    syncTriggerExpanded(false);
    sheet.lastFocus?.focus?.();
  }

  function open(returnFocus = doc.activeElement) {
    if (!sheet.root.hidden) return;
    sheet.lastFocus = returnFocus;
    sheet.root.hidden = false;
    syncTriggerExpanded(true);
    sheet.closeButton.focus();
  }

  sheet.onClose = close;

  function ensureTrigger() {
    const trigger = injectTriggerButton(doc);
    if (!trigger) return;
    trigger.setAttribute("aria-haspopup", "dialog");
    trigger.setAttribute("aria-controls", "shortcuts-sheet");
    trigger.setAttribute("aria-expanded", String(!sheet.root.hidden));
    if (boundTriggers.has(trigger)) return;
    boundTriggers.add(trigger);
    trigger.addEventListener("click", () => {
      if (typeof suppress === "function" && suppress()) return;
      if (sheet.root.hidden) open(trigger);
      else close();
    });
  }

  ensureTrigger();

  doc.addEventListener("keydown", (event) => {
    if (typeof suppress === "function" && suppress()) {
      // Suppressed mid-sheet means the app took over while it was open, so
      // put it away rather than leaving it floating over whatever took focus.
      if (!sheet.root.hidden) close();
      return;
    }

    // Escape closes the sheet from anywhere, including a text field - it is
    // the one key that has to work while you are typing.
    if (event.key === "Escape" && !sheet.root.hidden) {
      close();
      return;
    }

    // aria-modal="true" promises the page behind is out of reach, but Tab
    // kept walking into it. A local trap rather than modal.js's: that module
    // belongs to the SPA's build group, and the sheet holds one control.
    if (event.key === "Tab" && !sheet.root.hidden) {
      const focusable = [...sheet.root.querySelectorAll('button, a[href], [tabindex]:not([tabindex="-1"])')];
      if (!focusable.length) return;
      const first = focusable[0];
      const last = focusable[focusable.length - 1];
      const active = doc.activeElement;
      if (!sheet.root.contains(active) || (event.shiftKey && active === first) || (!event.shiftKey && active === last)) {
        event.preventDefault();
        (event.shiftKey ? last : first).focus();
      }
      return;
    }

    if (isTypingContext(event)) return;

    if (event.key === "?") {
      event.preventDefault();
      if (sheet.root.hidden) open();
      else close();
      return;
    }

    if (!sheet.root.hidden) return;

    for (const shortcut of shortcuts) {
      if (typeof shortcut.run !== "function") continue;
      const matches = shortcut.match
        ? shortcut.match(event)
        : shortcut.keys.includes(event.key);
      if (matches && shortcut.run(event) !== false) return;
    }
  });

  const api = { open: () => open(), close, shortcuts };
  instancesByDoc.set(doc, { api, ensureTrigger });
  return api;
}

function buildSheet(doc, shortcuts) {
  const root = doc.createElement("div");
  root.className = "shortcuts-sheet";
  root.id = "shortcuts-sheet";
  root.setAttribute("role", "dialog");
  root.setAttribute("aria-modal", "true");
  root.setAttribute("aria-labelledby", "shortcuts-sheet-title");
  root.hidden = true;

  const panel = doc.createElement("div");
  panel.className = "shortcuts-panel";

  const heading = doc.createElement("h2");
  heading.className = "shortcuts-title";
  heading.id = "shortcuts-sheet-title";
  heading.textContent = "Keyboard shortcuts";

  const list = doc.createElement("dl");
  list.className = "shortcuts-list";

  // One row per registered binding, plus `?` itself - which is bound by this
  // module rather than by the table, and so is the one entry added here.
  const rows = [
    ...shortcuts.map((s) => [s.keys, s.label]),
    [["Esc"], "Close this sheet"],
    [["?"], "Show or hide this sheet"],
  ];

  for (const [keys, label] of rows) {
    const term = doc.createElement("dt");
    for (const key of keys) {
      const kbd = doc.createElement("kbd");
      kbd.textContent = key;
      term.appendChild(kbd);
    }

    const detail = doc.createElement("dd");
    detail.textContent = label;
    list.append(term, detail);
  }

  const closeButton = doc.createElement("button");
  closeButton.type = "button";
  closeButton.className = "btn-sm shortcuts-close";
  closeButton.textContent = "Close";

  panel.append(heading, list, closeButton);
  root.appendChild(panel);

  const sheet = { root, closeButton, lastFocus: null, onClose: null };
  closeButton.addEventListener("click", () => {
    sheet.onClose?.();
  });
  // Clicking the backdrop dismisses, the same as Escape.
  root.addEventListener("click", (event) => {
    if (event.target !== root) return;
    sheet.onClose?.();
  });

  return sheet;
}
