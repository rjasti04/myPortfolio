import { showToast } from "./utils.js";
import {
  DEFAULT_COLORS,
  applyPaletteVariables,
  clearCustomPalette,
  deleteTheme,
  generateVariants,
  getContrast,
  getDerivedPalette,
  getUnsavedRawPalette,
  randomPalette,
  readActivePalette,
  readSavedPalette,
  readSiteDefault,
  readThemeLibrary,
  watchContrastPreference,
  resolveBackgroundHex,
  saveTheme,
  setActiveContrastUpdater,
  setUnsavedRawPalette,
  THEME_LIBRARY_LIMIT,
  THEME_NAME_MAX,
} from "./theme-palette.js";

const UNDO_STACK_LIMIT = 50;

/**
 * Binds the header palette panel.
 *
 * `openNow` is for a lazy load: main.js imports this module on the first click
 * of `#palette-toggle`, and navigation.js has already opened the dropdown by the
 * time the import lands - before this panel's click listener or open observer
 * existed. Passing it runs the open-populate step once, after binding, so that
 * first click still ends with the panel filled with what is on screen.
 */
export function initThemeCustomizer({ openNow = false } = {}) {
  const paletteBtn = document.getElementById("palette-toggle");
  const customizerDropdown = document.getElementById("theme-customizer-dropdown");
  const applyBtn = document.getElementById("theme-customizer-apply");
  const resetBtn = document.getElementById("theme-customizer-reset");
  const shuffleBtn = document.getElementById("theme-customizer-shuffle");
  const shuffleStatus = document.getElementById("theme-customizer-status");
  const themeChips = document.getElementById("theme-chips");
  const saveBtn = document.getElementById("theme-customizer-save");
  const saveForm = document.getElementById("theme-save-form");
  const saveNameInput = document.getElementById("theme-save-name");
  const saveConfirmBtn = document.getElementById("theme-save-confirm");
  const saveCancelBtn = document.getElementById("theme-save-cancel");
  const previewBadge = document.getElementById("theme-preview-badge");
  const undoBtn = document.getElementById("theme-customizer-undo");
  const contrastStatus = document.getElementById("color-contrast-status");

  if (!paletteBtn || !customizerDropdown) return;

  const defaultColors = DEFAULT_COLORS;

  const colorLabels = {
    primary: "Primary",
    secondary: "Secondary",
    accent: "Highlight",
  };

  const palettePresets = [
    "#C02645",
    "#D4A017",
    "#2ECDA7",
    "#0EA5E9",
    "#A855F7",
    "#6366F1",
    "#14B8A6",
    "#EC4899",
    "#F59E0B",
    "#84CC16",
    "#64748B",
    "#0F172A",
  ];

  const colorControls = {
    primary: document.getElementById("color-primary"),
    secondary: document.getElementById("color-secondary"),
    accent: document.getElementById("color-accent"),
  };

  const hexDisplays = {
    primary: document.getElementById("hex-primary"),
    secondary: document.getElementById("hex-secondary"),
    accent: document.getElementById("hex-accent"),
  };

  const customizerContent = customizerDropdown.querySelector(".customizer-content");
  const colorPopover = document.getElementById("theme-color-popover");
  const colorPopoverTitle = document.getElementById("color-popover-title");
  const colorPopoverPreview = document.getElementById("color-popover-preview");
  const colorPopoverHex = document.getElementById("color-popover-hex");
  const colorPopoverClose = document.getElementById("color-popover-close");
  const colorPopoverSwatches = document.getElementById("color-popover-swatches");
  let activeColorKey = null;
  let baselineRawPalette = null;
  const undoStack = [];

  function triplesEqual(a, b) {
    return Boolean(a && b) && a.primary === b.primary && a.secondary === b.secondary && a.accent === b.accent;
  }

  function syncUndoButton() {
    if (!undoBtn) return;
    undoBtn.disabled = undoStack.length === 0;
  }

  function syncPreviewBadge() {
    if (!previewBadge) return;
    if (!baselineRawPalette) {
      previewBadge.hidden = true;
      return;
    }
    const isDirty = !triplesEqual(currentRawTriple(), baselineRawPalette);
    previewBadge.hidden = !isDirty;
  }

  function clearOpenSessionState() {
    baselineRawPalette = null;
    undoStack.length = 0;
    syncUndoButton();
    syncPreviewBadge();
  }

  function resetOpenSessionState() {
    baselineRawPalette = currentRawTriple();
    undoStack.length = 0;
    syncUndoButton();
    syncPreviewBadge();
  }

  function recordUndoSnapshot(beforeTriple) {
    if (!beforeTriple) return;
    const afterTriple = currentRawTriple();
    if (triplesEqual(beforeTriple, afterTriple)) return;
    const top = undoStack[undoStack.length - 1];
    if (top && triplesEqual(top, beforeTriple)) return;
    if (!baselineRawPalette) {
      baselineRawPalette = { ...beforeTriple };
    }
    if (undoStack.length >= UNDO_STACK_LIMIT) undoStack.shift();
    undoStack.push({ ...beforeTriple });
    syncUndoButton();
    syncPreviewBadge();
  }

  function updateContrastStatus(isDark = document.body.classList.contains("dark-theme")) {
    if (!contrastStatus) return;
    if (!activeColorKey) {
      contrastStatus.textContent = "";
      delete contrastStatus.dataset.contrast;
      return;
    }

    const hex = getColorValue(activeColorKey);
    const { textHex } = generateVariants(hex, isDark);
    const bgHex = resolveBackgroundHex(isDark);
    const ratio = getContrast(textHex, bgHex);
    const passes = ratio >= 4.5;
    const rounded = passes ? Number(ratio.toFixed(1)) : Math.min(4.4, Number(ratio.toFixed(1)));
    const ratioText = `${rounded.toFixed(1)}:1`;

    contrastStatus.dataset.contrast = passes ? "pass" : "warn";
    contrastStatus.textContent = passes ? `AA text ${ratioText} · Pass` : `Low contrast ${ratioText} (< 4.5:1)`;
  }

  setActiveContrastUpdater(updateContrastStatus);

  function normalizeHex(value) {
    const raw = String(value || "")
      .trim()
      .replace(/^#/, "");
    if (!/^([0-9a-fA-F]{3}|[0-9a-fA-F]{6})$/.test(raw)) return null;
    const hex =
      raw.length === 3
        ? raw
            .split("")
            .map((char) => char + char)
            .join("")
        : raw;
    return `#${hex.toUpperCase()}`;
  }

  function getColorValue(key) {
    const stored = colorControls[key]?.dataset.colorValue;
    return normalizeHex(stored) || defaultColors[key];
  }

  function updateSelectedSwatches(value) {
    const normalized = normalizeHex(value);
    colorPopoverSwatches?.querySelectorAll(".color-swatch-option").forEach((button) => {
      button.classList.toggle("is-selected", normalizeHex(button.dataset.color) === normalized);
    });
  }

  function setColorValue(key, value, { preview = false, syncPopover = true } = {}) {
    const normalized = normalizeHex(value);
    const control = colorControls[key];
    if (!normalized || !control) return false;

    control.dataset.colorValue = normalized;
    control.style.setProperty("--selected-color", normalized);
    if (hexDisplays[key]) hexDisplays[key].textContent = normalized;

    if (syncPopover && activeColorKey === key) {
      if (colorPopoverHex) colorPopoverHex.value = normalized;
      colorPopoverPreview?.style.setProperty("--selected-color", normalized);
      updateSelectedSwatches(normalized);
    }

    if (preview) previewPalette();
    return true;
  }

  function updateHexDisplays() {
    Object.keys(colorControls).forEach((key) => {
      setColorValue(key, getColorValue(key), { syncPopover: false });
    });
  }

  function positionColorPopover(control) {
    if (!colorPopover || !customizerContent || !control) return;

    const contentRect = customizerContent.getBoundingClientRect();
    const controlRect = control.getBoundingClientRect();
    const popoverHeight = colorPopover.offsetHeight;
    const contentHeight = customizerContent.offsetHeight;
    const belowTop = controlRect.bottom - contentRect.top + 8;
    const aboveTop = controlRect.top - contentRect.top - popoverHeight - 8;
    const maxTop = Math.max(12, contentHeight - popoverHeight - 12);
    const canFitBelow = belowTop + popoverHeight <= contentHeight - 12;
    const nextTop = canFitBelow ? belowTop : Math.max(12, Math.min(aboveTop, maxTop));

    customizerContent.style.setProperty("--color-popover-top", `${nextTop}px`);
    colorPopover.style.visibility = "";
  }

  function closeColorPopover({ restoreFocus = false } = {}) {
    const activeControl = activeColorKey ? colorControls[activeColorKey] : null;
    activeColorKey = null;

    Object.values(colorControls).forEach((control) => {
      control?.classList.remove("is-active");
      control?.setAttribute("aria-expanded", "false");
    });

    if (colorPopover) {
      colorPopover.hidden = true;
      colorPopover.style.visibility = "";
    }
    updateContrastStatus();

    if (restoreFocus) activeControl?.focus();
  }

  function openColorPopover(key) {
    const control = colorControls[key];
    if (!control || !colorPopover) return;

    Object.values(colorControls).forEach((item) => {
      item?.classList.remove("is-active");
      item?.setAttribute("aria-expanded", "false");
    });

    activeColorKey = key;
    const value = getColorValue(key);
    control.classList.add("is-active");
    control.setAttribute("aria-expanded", "true");

    if (colorPopoverTitle) colorPopoverTitle.textContent = colorLabels[key];
    if (colorPopoverHex) {
      colorPopoverHex.value = value;
      colorPopoverHex.setAttribute("aria-invalid", "false");
    }
    colorPopoverPreview?.style.setProperty("--selected-color", value);
    updateSelectedSwatches(value);

    colorPopover.hidden = false;
    colorPopover.style.visibility = "hidden";
    updateContrastStatus();
    positionColorPopover(control);

    // BUG FIX ROOT CAUSE: For keyboard accessibility, programmatically move focus to the text input
    // when popover opens, selecting its content for easy typing.
    if (colorPopoverHex) {
      colorPopoverHex.focus();
      colorPopoverHex.select();
    }
  }

  // Fill the controls with what the page is CURRENTLY painting, in priority
  // order: an unsaved roll from either shuffle, then the saved palette, then
  // the shipped defaults. The order matters - open the panel after rolling on
  // the landing view and the controls have to show that roll, or Apply would
  // quietly save a palette the visitor never saw.
  function loadDefaults() {
    const active = getUnsavedRawPalette() || readActivePalette()?.raw || defaultColors;
    setColorValue("primary", active.primary || defaultColors.primary);
    setColorValue("secondary", active.secondary || defaultColors.secondary);
    setColorValue("accent", active.accent || defaultColors.accent);
    updateHexDisplays();
  }

  // What every open of the panel does: the toggle's click listener below, and a
  // lazy load that arrives after the opening click (`openNow`).
  function populateOnOpen() {
    loadDefaults();
    closeColorPopover();
    closeSaveForm();
    renderThemeLibrary();
    // Derived from the colours rather than remembered, so it survives a reload:
    // open the panel on a palette that IS one of the saved themes and that chip
    // is lit and Save offers to update it, exactly as if it had just been
    // clicked. An edit then keeps that theme loaded until something switches
    // away from it.
    setActiveTheme(themeIdMatchingControls());
    // Drop the last announcement so re-opening the panel cannot read out hex
    // codes, or a save confirmation, that no longer describe what is on screen.
    if (shuffleStatus) shuffleStatus.textContent = "";
    resetOpenSessionState();
  }

  paletteBtn.addEventListener("click", () => {
    if (wasOpen && !customizerDropdown.classList.contains("is-open")) return;
    populateOnOpen();
  });

  const closeModal = () => {
    if (customizerDropdown) {
      customizerDropdown.classList.remove("is-open");
      paletteBtn.setAttribute("aria-expanded", "false");
      customizerDropdown.querySelector(".header-dropdown-menu")?.setAttribute("aria-hidden", "true");
      document.body.classList.remove("dropdown-open");
    }
  };

  // What was on screen the moment the panel opened: a roll from the landing
  // view, an older preview, or nothing at all. Cancelling restores THIS rather
  // than the saved palette, because cancel means "undo what I did in here" -
  // and a roll made before the panel was ever opened was never the panel's to
  // throw away. Apply and Reset clear it, so neither is undone on the way out.
  let paletteOnOpen = null;

  function restorePaletteOnOpen() {
    const restored = paletteOnOpen;
    setUnsavedRawPalette(restored);
    paletteOnOpen = null;
    clearCustomPalette();

    if (restored) {
      const { primary, secondary, accent } = restored;
      applyPaletteVariables(
        getDerivedPalette(primary, secondary, accent),
        document.body.classList.contains("dark-theme"),
      );
      return;
    }

    const saved = readSavedPalette();
    if (saved) {
      applyPaletteVariables(saved, document.body.classList.contains("dark-theme"));
    } else {
      // Clearing a palette that failed to parse. Best-effort: the same blocked
      // storage that makes this necessary is what makes it throw.
      try {
        if (localStorage.getItem("rj_theme_palette")) localStorage.removeItem("rj_theme_palette");
      } catch (e) {
        /* storage unavailable - nothing to clean up that we can reach */
      }
      // With no palette of their own, the visitor wears the site default.
      const fallback = readSiteDefault();
      if (fallback) applyPaletteVariables(fallback.palette, document.body.classList.contains("dark-theme"));
    }
  }

  let wasOpen = false;
  const observer = new MutationObserver((mutations) => {
    mutations.forEach((mutation) => {
      if (mutation.attributeName === "class") {
        const isOpen = customizerDropdown.classList.contains("is-open");
        if (!wasOpen && isOpen) {
          // Snapshot taken here rather than in the toggle's own click handler
          // so every way in is covered - the header button, and anything else
          // that adds `is-open`. Copied because it is a record of a past
          // moment, not a second name for the live palette.
          const unsaved = getUnsavedRawPalette();
          paletteOnOpen = unsaved ? { ...unsaved } : null;
          if (!baselineRawPalette) {
            loadDefaults();
            resetOpenSessionState();
          }
        } else if (wasOpen && !isOpen) {
          // Dropdown just closed (via click-outside, Escape, or Apply/Reset).
          // Roll back to whatever the panel opened showing, which discards
          // every preview made inside it and leaves everything made before it
          // alone.
          closeColorPopover();
          restorePaletteOnOpen();
          clearOpenSessionState();
        }
        wasOpen = isOpen;
      }
    });
  });
  observer.observe(customizerDropdown, { attributes: true });

  if (contrastStatus && typeof MutationObserver === "function") {
    const bodyThemeObserver = new MutationObserver(() => {
      if (activeColorKey && colorPopover && !colorPopover.hidden) {
        updateContrastStatus();
      }
    });
    bodyThemeObserver.observe(document.body, { attributes: true, attributeFilter: ["class"] });
  }

  // Idempotent: main.js starts it at boot, since this panel now loads lazily.
  watchContrastPreference();

  function previewPalette() {
    updateHexDisplays();
    const rawPrimary = getColorValue("primary");
    const rawSecondary = getColorValue("secondary");
    const rawAccent = getColorValue("accent");

    // Recorded as the unsaved palette for the same reason a roll is: a
    // light/dark flip mid-edit must re-derive what the controls say, not throw
    // the edit away and repaint the saved palette.
    setUnsavedRawPalette({ primary: rawPrimary, secondary: rawSecondary, accent: rawAccent });
    const palette = getDerivedPalette(rawPrimary, rawSecondary, rawAccent);
    applyPaletteVariables(palette, document.body.classList.contains("dark-theme"));
    // Every path that changes a colour lands here, which makes it the one place
    // that can tell the loaded theme's chip it is now showing something the
    // saved theme does not hold.
    syncThemeChipState();
    syncPreviewBadge();
    if (activeColorKey && colorPopover && !colorPopover.hidden) {
      updateContrastStatus();
    }
  }

  function buildPresetSwatches() {
    if (!colorPopoverSwatches || colorPopoverSwatches.children.length) return;

    palettePresets.forEach((color) => {
      const normalized = normalizeHex(color);
      if (!normalized) return;

      const button = document.createElement("button");
      const chip = document.createElement("span");
      button.type = "button";
      button.className = "color-swatch-option";
      button.dataset.color = normalized;
      button.setAttribute("aria-label", normalized);
      chip.className = "color-swatch-chip";
      chip.style.setProperty("--selected-color", normalized);
      button.append(chip);
      colorPopoverSwatches.append(button);
    });
  }

  buildPresetSwatches();

  Object.entries(colorControls).forEach(([key, control]) => {
    control?.addEventListener("click", (event) => {
      event.stopPropagation();

      if (activeColorKey === key && !colorPopover?.hidden) {
        closeColorPopover({ restoreFocus: true });
        return;
      }

      openColorPopover(key);
    });
  });

  colorPopoverSwatches?.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const swatch = target?.closest(".color-swatch-option");
    if (!swatch || !activeColorKey) return;

    const before = currentRawTriple();
    setColorValue(activeColorKey, swatch.dataset.color, { preview: true });
    recordUndoSnapshot(before);
  });

  colorPopoverHex?.addEventListener("input", () => {
    if (!activeColorKey) return;

    const normalized = normalizeHex(colorPopoverHex.value);
    if (!colorPopoverHex.value.trim()) {
      colorPopoverHex.setAttribute("aria-invalid", "false");
      return;
    }

    if (!normalized) {
      colorPopoverHex.setAttribute("aria-invalid", "true");
      return;
    }

    colorPopoverHex.setAttribute("aria-invalid", "false");
    // Three digits are a colour, but also the first half of six. They are
    // expanded on Enter or on leaving the field, not under the visitor's typing.
    if (colorPopoverHex.value.trim().replace(/^#/, "").length === 3) return;
    const before = currentRawTriple();
    setColorValue(activeColorKey, normalized, { preview: true });
    recordUndoSnapshot(before);
  });

  colorPopoverHex?.addEventListener("blur", () => {
    if (!activeColorKey) return;

    const normalized = normalizeHex(colorPopoverHex.value);
    if (normalized && normalized !== getColorValue(activeColorKey)) {
      const before = currentRawTriple();
      setColorValue(activeColorKey, normalized, { preview: true });
      recordUndoSnapshot(before);
      return;
    }

    colorPopoverHex.value = getColorValue(activeColorKey);
    colorPopoverHex.setAttribute("aria-invalid", "false");
  });

  colorPopoverClose?.addEventListener("click", () => {
    closeColorPopover({ restoreFocus: true });
  });

  colorPopover?.addEventListener("keydown", (event) => {
    if (event.key === "Escape") {
      event.stopPropagation();
      closeColorPopover({ restoreFocus: true });
    }

    if (event.key === "Enter" && event.target === colorPopoverHex) {
      if (event.isComposing || event.keyCode === 229) return;
      const normalized = normalizeHex(colorPopoverHex.value);
      if (!normalized || !activeColorKey) return;

      event.preventDefault();
      const before = currentRawTriple();
      setColorValue(activeColorKey, normalized, { preview: true });
      recordUndoSnapshot(before);
      closeColorPopover({ restoreFocus: true });
    }
  });

  customizerDropdown.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target || !activeColorKey || colorPopover?.hidden) return;
    if (target.closest(".color-input-wrapper") || colorPopover?.contains(target)) return;

    closeColorPopover();
  });

  let customizerResizeTimeout;
  window.addEventListener("resize", () => {
    if (!activeColorKey || colorPopover?.hidden) return;

    // BUG FIX ROOT CAUSE: Calling layout calculations on every resize tick causes layout thrashing.
    // We debounce the calculation to reduce CPU load.
    clearTimeout(customizerResizeTimeout);
    customizerResizeTimeout = setTimeout(() => {
      if (activeColorKey && colorControls[activeColorKey]) {
        positionColorPopover(colorControls[activeColorKey]);
      }
    }, 100);
  });

  const themePresets = {
    matrix: { primary: "#03A062", secondary: "#10B981", accent: "#14B8A6" },
    nord: { primary: "#88C0D0", secondary: "#81A1C1", accent: "#A3BE8C" },
    dracula: { primary: "#BD93F9", secondary: "#FF79C6", accent: "#50FA7B" },
  };

  /**
   * Paint a chip's swatch from the triple it applies. The `::before` bar in
   * styles.css reads these; CSSOM writes are allowed under `style-src 'self'`,
   * where a `style` attribute would not be.
   */
  function paintChip(chip, colors) {
    if (!colors) return;
    chip.style.setProperty("--chip-a", colors.primary);
    chip.style.setProperty("--chip-b", colors.secondary);
    chip.style.setProperty("--chip-c", colors.accent);
  }
  themeChips?.querySelectorAll("[data-preset]").forEach((chip) => paintChip(chip, themePresets[chip.dataset.preset]));

  /**
   * Load one triple into the three controls and paint it. All three writes go
   * in with `preview: false` and only the last previews, so the palette is
   * derived and applied once rather than three times on the way to the colours
   * that were asked for. Shared by the built-in presets, the saved themes and
   * the shuffle, because from here they are the same gesture.
   */
  function applyRawTriple(colors) {
    if (!colors) return;
    setColorValue("primary", colors.primary, { preview: false, syncPopover: false });
    setColorValue("secondary", colors.secondary, { preview: false, syncPopover: false });
    setColorValue("accent", colors.accent, { preview: true, syncPopover: false });
    closeColorPopover();
  }

  function announce(message) {
    if (shuffleStatus) shuffleStatus.textContent = message;
  }

  // ── Saved themes ──
  // Which saved theme the panel is working on, or null. Loading a chip sets it
  // and an edit KEEPS it: the point is that the colours in the controls still
  // belong to that theme, so Save can write them back to it.
  //
  // Without this the library was write-once from the panel. Overwriting by name
  // has always worked (see `saveTheme`), but nothing said so - the Save field
  // opened empty, no chip looked loaded, and Apply, the one button that reads
  // like a commit, writes the ACTIVE palette and leaves the named theme on the
  // colours it was first saved with. Editing a saved theme and pressing Apply
  // therefore looked like a save that did nothing.
  let activeThemeId = null;

  /** The three controls as a raw triple, in the shape the library stores. */
  function currentRawTriple() {
    return {
      primary: getColorValue("primary"),
      secondary: getColorValue("secondary"),
      accent: getColorValue("accent"),
    };
  }

  /** The saved theme whose colours are exactly what the controls hold, if any. */
  function themeIdMatchingControls() {
    const current = currentRawTriple();
    const match = readThemeLibrary().find((entry) =>
      ["primary", "secondary", "accent"].every((key) => normalizeHex(entry.raw[key]) === current[key]),
    );
    return match ? match.id : null;
  }

  /** The active theme's entry, re-read from storage rather than cached. */
  function activeThemeEntry() {
    if (!activeThemeId) return null;
    return readThemeLibrary().find((entry) => entry.id === activeThemeId) || null;
  }

  /**
   * Light the loaded theme's chip, and mark it when the controls have moved off
   * the colours that theme holds.
   *
   * The marker is the answer to "I changed a colour and my theme did not": an
   * edit is a preview until it is saved, and the chip is the only place that
   * can say so while it is still true. `aria-pressed` rather than a class
   * alone, because a screen reader has no other way to tell which of a row of
   * chips the panel is working on.
   */
  function syncThemeChipState() {
    const entry = activeThemeEntry();
    const edited =
      !!entry && ["primary", "secondary", "accent"].some((key) => normalizeHex(entry.raw[key]) !== getColorValue(key));

    themeChips?.querySelectorAll(".theme-chip-apply").forEach((chip) => {
      const isActive = chip.dataset.themeId === activeThemeId;
      chip.classList.toggle("is-active", isActive);
      chip.classList.toggle("is-edited", isActive && edited);
      chip.setAttribute("aria-pressed", String(isActive));
      chip.title = isActive && edited ? `Save to update ${chip.textContent}` : `Apply ${chip.textContent}`;
    });
  }

  /** Point the panel at one saved theme, or at none. */
  function setActiveTheme(id) {
    activeThemeId = id;
    syncThemeChipState();
  }

  // Rendered rather than authored, so the row rebuilds from storage after every
  // save and delete. The built-in chips are markup and are left alone; only the
  // saved ones are torn down and rebuilt, which is also why they carry a class
  // of their own rather than being told apart by position.
  function renderThemeLibrary() {
    if (!themeChips) return;
    themeChips.querySelectorAll(".theme-chip").forEach((chip) => chip.remove());

    readThemeLibrary().forEach((entry) => {
      const chip = document.createElement("span");
      chip.className = "theme-chip";

      // Two buttons rather than one with a nested control: a button inside a
      // button is invalid, and "apply this" and "delete this" are genuinely
      // two actions that each need their own accessible name.
      const apply = document.createElement("button");
      apply.type = "button";
      apply.className = "preset-btn theme-chip-apply";
      apply.dataset.themeId = entry.id;
      apply.title = `Apply ${entry.name}`;
      apply.setAttribute("aria-pressed", "false");
      paintChip(apply, entry.raw);

      // The name is a span rather than a bare text node so it can truncate:
      // `text-overflow` needs a block-level box and the button itself is a
      // flex container. `textContent` still reads as the name either way,
      // which is what the title above and `syncThemeChipState` go on.
      const label = document.createElement("span");
      label.className = "theme-chip-name";
      label.textContent = entry.name;
      apply.append(label);

      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "theme-chip-remove";
      remove.dataset.removeId = entry.id;
      remove.title = `Delete ${entry.name}`;
      remove.setAttribute("aria-label", `Delete saved theme ${entry.name}`);
      remove.innerHTML = '<i class="fas fa-times" aria-hidden="true"></i>';

      chip.append(apply, remove);
      themeChips.append(chip);
    });

    // The row was just rebuilt, so the loaded theme has to be marked again -
    // a save re-renders, and what it wrote is what the panel is still editing.
    syncThemeChipState();
  }

  // One delegated handler instead of binding each chip: the saved ones are
  // created and destroyed as the library changes, and re-binding on every
  // render is how listeners get left behind on detached nodes.
  themeChips?.addEventListener("click", async (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;

    const remove = target.closest("[data-remove-id]");
    if (remove) {
      event.stopPropagation();
      const entry = readThemeLibrary().find((item) => item.id === remove.dataset.removeId);
      deleteTheme(remove.dataset.removeId);
      // The colours stay on screen, but they are nobody's theme now - Save has
      // to offer a new name rather than an update to something that is gone.
      if (activeThemeId === remove.dataset.removeId) activeThemeId = null;
      renderThemeLibrary();
      announce(entry ? `Deleted saved theme ${entry.name}.` : "Saved theme deleted.");
      showToast(entry ? `Deleted saved theme "${entry.name}".` : "Saved theme deleted.", "info");
      return;
    }

    const saved = target.closest("[data-theme-id]");
    if (saved) {
      event.stopPropagation();
      const entry = readThemeLibrary().find((item) => item.id === saved.dataset.themeId);
      if (entry) {
        const before = currentRawTriple();
        applyRawTriple(entry.raw);
        recordUndoSnapshot(before);
        setActiveTheme(entry.id);
        announce(`${entry.name} loaded. Press Apply to keep it, or Save to update it after an edit.`);
      }
      return;
    }

    const preset = target.closest("[data-preset]");
    if (preset) {
      event.stopPropagation();
      const before = currentRawTriple();
      applyRawTriple(themePresets[preset.dataset.preset]);
      recordUndoSnapshot(before);
      // A built-in is a different theme, not an edit of the loaded one, so the
      // panel stops pointing at it - Save must not silently overwrite a saved
      // theme with Dracula. Derived rather than nulled so a saved theme holding
      // exactly these colours still lights up.
      setActiveTheme(themeIdMatchingControls());
    }
  });

  /**
   * "Save" or "Update", live as the name is typed.
   *
   * Saving over a name you already used replaces that theme, and a button that
   * says Save while it is about to replace something is how that goes
   * unnoticed. This is the only place the rule is visible BEFORE the write.
   */
  function syncSaveConfirmLabel() {
    if (!saveConfirmBtn || !saveNameInput) return;
    const typed = saveNameInput.value.trim().toLowerCase();
    const exists = typed !== "" && readThemeLibrary().some((entry) => entry.name.toLowerCase() === typed);
    saveConfirmBtn.textContent = exists ? "Update" : "Save";
  }

  function closeSaveForm({ restoreFocus = false } = {}) {
    if (!saveForm) return;
    saveForm.hidden = true;
    if (saveNameInput) saveNameInput.value = "";
    syncSaveConfirmLabel();
    if (restoreFocus) saveBtn?.focus();
  }

  saveNameInput?.addEventListener("input", syncSaveConfirmLabel);

  saveBtn?.addEventListener("click", (event) => {
    event.stopPropagation();
    if (!saveForm) return;

    if (!saveForm.hidden) {
      closeSaveForm({ restoreFocus: true });
      return;
    }

    closeColorPopover();
    saveForm.hidden = false;

    // Opened on a loaded theme, the field carries that theme's name, selected.
    // Enter then UPDATES it - which is what editing a saved theme and pressing
    // Save is asking for - and typing replaces the name outright for anyone who
    // meant to save a second theme instead. An empty field made the update path
    // exist only for a visitor who happened to retype the name exactly.
    const active = activeThemeEntry();
    if (saveNameInput && active) saveNameInput.value = active.name;
    syncSaveConfirmLabel();
    saveNameInput?.focus();
    if (active) saveNameInput?.select();
  });

  function commitSave() {
    if (!saveNameInput) return;

    const result = saveTheme(saveNameInput.value, currentRawTriple());

    if (!result.ok) {
      // Said out loud rather than swallowed: a save that silently does nothing
      // is indistinguishable from a broken button.
      const reason =
        result.reason === "full"
          ? `You can save ${THEME_LIBRARY_LIMIT} themes. Delete one first.`
          : result.reason === "empty"
            ? "Give the theme a name first."
            : "This browser would not store the theme.";
      announce(reason);
      saveNameInput.focus();
      return;
    }

    const name = saveNameInput.value.trim().slice(0, THEME_NAME_MAX);
    closeSaveForm({ restoreFocus: true });
    renderThemeLibrary();
    // The panel now belongs to what was just written, whichever name it landed
    // under, so a second edit updates THAT theme rather than the one loaded
    // before it.
    setActiveTheme(result.id);
    announce(result.replaced ? `Updated saved theme ${name}.` : `Saved theme ${name}.`);
    showToast(result.replaced ? `Updated saved theme "${name}".` : `Saved theme "${name}".`, "success");
  }

  saveConfirmBtn?.addEventListener("click", (event) => {
    event.stopPropagation();
    commitSave();
  });

  saveCancelBtn?.addEventListener("click", (event) => {
    event.stopPropagation();
    closeSaveForm({ restoreFocus: true });
  });

  saveNameInput?.addEventListener("keydown", (event) => {
    if (event.key === "Enter") {
      if (event.isComposing || event.keyCode === 229) return;
      event.preventDefault();
      commitSave();
    }
    if (event.key === "Escape") {
      // Stopped here so Escape closes the name field rather than the whole
      // panel - the visitor is cancelling one step, not the whole errand.
      event.stopPropagation();
      closeSaveForm({ restoreFocus: true });
    }
  });

  renderThemeLibrary();

  // Same shape as a preset click, and deliberately so: all three controls are
  // set with `preview: false` and only the last one previews, so the palette
  // is derived and applied ONCE rather than three times on the way to the
  // colours the user actually asked for.
  //
  // Like the presets and like a hand-typed hex, this is a preview and not a
  // commit - the MutationObserver above rolls the palette back to what the
  // panel opened on if it closes without Apply. Pressing the button repeatedly
  // costs nothing.
  shuffleBtn?.addEventListener("click", (event) => {
    event.stopPropagation();

    const before = currentRawTriple();
    const next = randomPalette(getColorValue("primary"));
    setUnsavedRawPalette(next);
    setColorValue("primary", next.primary, { preview: false, syncPopover: false });
    setColorValue("secondary", next.secondary, { preview: false, syncPopover: false });
    setColorValue("accent", next.accent, { preview: true, syncPopover: false });
    recordUndoSnapshot(before);
    closeColorPopover();
    // A roll is a new palette, not an edit of the loaded theme - same reasoning
    // as the built-in presets above.
    setActiveTheme(themeIdMatchingControls());
    announce(`Random colors applied. Primary ${next.primary}, secondary ${next.secondary}, highlight ${next.accent}.`);
  });

  undoBtn?.addEventListener("click", (event) => {
    event.stopPropagation();
    if (!undoStack.length) return;

    const previous = undoStack.pop();
    setColorValue("primary", previous.primary, { preview: false, syncPopover: true });
    setColorValue("secondary", previous.secondary, { preview: false, syncPopover: true });
    setColorValue("accent", previous.accent, { preview: true, syncPopover: true });
    if (colorPopoverHex) colorPopoverHex.setAttribute("aria-invalid", "false");
    if (!activeThemeId) {
      setActiveTheme(themeIdMatchingControls());
    } else {
      syncThemeChipState();
    }
    syncUndoButton();
    syncPreviewBadge();
    announce(
      `Undid color change. Primary ${previous.primary}, secondary ${previous.secondary}, highlight ${previous.accent}.`,
    );
  });

  applyBtn?.addEventListener("click", () => {
    const rawPrimary = getColorValue("primary");
    const rawSecondary = getColorValue("secondary");
    const rawAccent = getColorValue("accent");

    const palette = getDerivedPalette(rawPrimary, rawSecondary, rawAccent);
    try {
      localStorage.setItem("rj_theme_palette", JSON.stringify(palette));
    } catch {
      // Blocked or full storage: still apply in memory for this session.
    }
    // No longer unsaved - and clearing both of these before the close observer
    // runs is what stops that observer from reverting what was just saved, or
    // resurrecting the palette the panel happened to open on.
    setUnsavedRawPalette(null);
    paletteOnOpen = null;
    clearOpenSessionState();
    // Repaints the palette, and `applyPaletteVariables` carries the meta tag
    // with it - Apply is no longer the only thing that moves the browser bar.
    applyPaletteVariables(palette, document.body.classList.contains("dark-theme"));
    closeModal();
    showToast("Colors applied.", "success");
  });

  resetBtn?.addEventListener("click", () => {
    try {
      localStorage.removeItem("rj_theme_palette");
    } catch {
      // Blocked storage: still reset in memory.
    }
    // Reset means the shipped defaults, so the snapshot goes with it - closing
    // the panel afterwards must not paint a roll back over them. The saved
    // themes survive it (Reset is not a delete), but none of them is loaded any
    // more.
    setUnsavedRawPalette(null);
    paletteOnOpen = null;
    clearOpenSessionState();
    setActiveTheme(null);
    clearCustomPalette();
    // Reset removes the visitor's own palette, so the admin's site default -
    // when there is one - is what they fall back to, not the shipped colours.
    const fallback = readSiteDefault();
    if (fallback) applyPaletteVariables(fallback.palette, document.body.classList.contains("dark-theme"));
    closeModal();
    showToast(fallback ? "Colors reset to the site default." : "Colors reset.", "info");
  });

  clearOpenSessionState();

  // The lazy load's opening click. navigation.js added `is-open` before the
  // observer above was watching, so its "just opened" branch never ran: take
  // the same snapshot here, so a cancel still rolls back to what the panel
  // opened showing, then fill the panel. A click that opened and closed it again
  // before the import landed leaves nothing to fill - the next click will.
  if (openNow && customizerDropdown.classList.contains("is-open")) {
    const unsaved = getUnsavedRawPalette();
    paletteOnOpen = unsaved ? { ...unsaved } : null;
    wasOpen = true;
    populateOnOpen();
  }
}
