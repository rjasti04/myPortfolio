/**
 * Interactive custom date range picker popover for activity reporting.
 *
 * Provides a month calendar grid with two-click start/end range selection,
 * hover preview, future-date disallowance, and 365-day range cap.
 * Pure vanilla ES module; zero external dependencies (ADR-001, ADR-016).
 */

import { el, icon } from "./admin-ui.js";

const DAY_MS = 86_400_000;
const MAX_SPAN_DAYS = 365;
const WEEKDAYS = ["Su", "Mo", "Tu", "We", "Th", "Fr", "Sa"];
const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

export function toIsoDate(d) {
  if (!d) return "";
  const year = d.getUTCFullYear();
  const month = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

export function parseIsoDate(str) {
  if (!str || typeof str !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(str)) return null;
  const [y, m, d] = str.split("-").map(Number);
  const date = new Date(Date.UTC(y, m - 1, d));
  if (Number.isNaN(date.getTime())) return null;
  if (date.getUTCFullYear() !== y || date.getUTCMonth() !== m - 1 || date.getUTCDate() !== d) {
    return null;
  }
  return date;
}

export function formatRangeLabel(startIso, endIso) {
  if (!startIso) return "Custom";
  const start = parseIsoDate(startIso);
  if (!start) return "Custom";
  if (!endIso || startIso === endIso) {
    return start.toLocaleDateString(undefined, { month: "short", day: "numeric", timeZone: "UTC" });
  }
  const end = parseIsoDate(endIso);
  if (!end) return "Custom";
  const sameYear = start.getUTCFullYear() === end.getUTCFullYear();
  const currentYear = start.getUTCFullYear() === new Date().getUTCFullYear();
  const startStr = start.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...(!sameYear ? { year: "numeric" } : {}),
    timeZone: "UTC",
  });
  const endStr = end.toLocaleDateString(undefined, {
    month: "short",
    day: "numeric",
    ...((sameYear && !currentYear) || !sameYear ? { year: "numeric" } : {}),
    timeZone: "UTC",
  });
  return `${startStr} – ${endStr}`;
}

function getTodayUtc() {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/**
 * Creates and attaches a custom date range picker popover to an anchor button.
 *
 * @param {Object} options
 * @param {HTMLElement} options.anchor The button that toggles the popover.
 * @param {Function} options.onApply Callback ({ startDate, endDate }) => void.
 * @param {Function} options.onReset Callback () => void.
 * @param {Object} [options.initialRange] Optional initial { startDate, endDate }.
 */
export function createDateRangePicker({ anchor, onApply = () => {}, onReset = () => {}, initialRange = null } = {}) {
  const today = getTodayUtc();
  const todayIso = toIsoDate(today);

  let viewDate = initialRange?.startDate ? parseIsoDate(initialRange.startDate) || today : today;
  let viewYear = viewDate.getUTCFullYear();
  let viewMonth = viewDate.getUTCMonth();

  let selectedStart = initialRange?.startDate || null;
  let selectedEnd = initialRange?.endDate || null;
  let appliedStart = selectedStart;
  let appliedEnd = selectedEnd;
  let hoverDate = null;

  // --- Popover DOM Elements ------------------------------------------------
  const backdrop = el("div", "admin-calendar-backdrop");
  backdrop.hidden = true;

  const popover = el("div", "admin-calendar-popover");
  popover.setAttribute("role", "dialog");
  popover.setAttribute("aria-label", "Custom date range picker");
  popover.setAttribute("aria-modal", "true");
  popover.hidden = true;

  // Header: Prev, Title, Next
  const header = el("div", "admin-calendar-header");
  const prevBtn = el("button", "admin-calendar-nav admin-calendar-nav--prev");
  prevBtn.type = "button";
  prevBtn.setAttribute("aria-label", "Previous month");
  prevBtn.appendChild(icon("chevron-left"));

  const title = el("h4", "admin-calendar-title");
  title.setAttribute("aria-live", "polite");

  const nextBtn = el("button", "admin-calendar-nav admin-calendar-nav--next");
  nextBtn.type = "button";
  nextBtn.setAttribute("aria-label", "Next month");
  nextBtn.appendChild(icon("chevron-right"));
  header.append(prevBtn, title, nextBtn);

  // Weekdays row
  const weekdays = el("div", "admin-calendar-weekdays");
  weekdays.setAttribute("aria-hidden", "true");
  WEEKDAYS.forEach((w) => weekdays.appendChild(el("span", "admin-calendar-weekday", w)));

  // Days grid
  const grid = el("div", "admin-calendar-grid");
  grid.setAttribute("role", "grid");
  grid.setAttribute("aria-label", "Month days");

  // Summary message
  const summary = el("div", "admin-calendar-summary");

  // Action buttons
  const actions = el("div", "admin-calendar-actions");
  const resetBtn = el("button", "admin-calendar-btn admin-calendar-btn--reset", "Reset");
  resetBtn.type = "button";

  const cancelBtn = el("button", "admin-calendar-btn admin-calendar-btn--cancel", "Cancel");
  cancelBtn.type = "button";

  const applyBtn = el("button", "admin-calendar-btn admin-calendar-btn--apply", "Apply");
  applyBtn.type = "button";
  applyBtn.disabled = true;

  actions.append(resetBtn, cancelBtn, applyBtn);
  popover.append(header, weekdays, grid, summary, actions);

  // Mount to document body for unclipped viewport positioning
  document.body.appendChild(backdrop);
  document.body.appendChild(popover);

  // --- Rendering -----------------------------------------------------------
  function render() {
    title.textContent = `${MONTH_NAMES[viewMonth]} ${viewYear}`;

    // Cannot navigate past the current month in UTC
    const isCurrentMonthOrFuture =
      viewYear > today.getUTCFullYear() || (viewYear === today.getUTCFullYear() && viewMonth >= today.getUTCMonth());
    nextBtn.disabled = isCurrentMonthOrFuture;

    grid.replaceChildren();

    const firstDay = new Date(Date.UTC(viewYear, viewMonth, 1));
    const startWeekday = firstDay.getUTCDay();
    const daysInMonth = new Date(Date.UTC(viewYear, viewMonth + 1, 0)).getUTCDate();

    // Spacers for weekdays prior to 1st of month
    for (let i = 0; i < startWeekday; i++) {
      const spacer = el("span", "admin-calendar-spacer");
      spacer.setAttribute("aria-hidden", "true");
      grid.appendChild(spacer);
    }

    const startObj = selectedStart ? parseIsoDate(selectedStart) : null;
    const endObj = selectedEnd ? parseIsoDate(selectedEnd) : null;

    for (let d = 1; d <= daysInMonth; d++) {
      const dayDate = new Date(Date.UTC(viewYear, viewMonth, d));
      const iso = toIsoDate(dayDate);
      const dayBtn = el("button", "admin-calendar-day", String(d));
      dayBtn.type = "button";
      dayBtn.dataset.date = iso;
      dayBtn.setAttribute("role", "gridcell");

      // Future dates are disabled
      const isFuture = dayDate > today;
      // If start is picked and no end, dates beyond 365 days from start are disabled
      let exceedsMaxSpan = false;
      if (startObj && !endObj) {
        const diffDays = Math.round((dayDate - startObj) / DAY_MS);
        if (diffDays > MAX_SPAN_DAYS) exceedsMaxSpan = true;
      }

      if (isFuture || exceedsMaxSpan) {
        dayBtn.disabled = true;
        dayBtn.classList.add("is-disabled");
      }

      if (iso === todayIso) dayBtn.classList.add("is-today");

      if (selectedStart && iso === selectedStart) {
        dayBtn.classList.add("is-selected-start");
        dayBtn.setAttribute("aria-selected", "true");
      }
      if (selectedEnd && iso === selectedEnd) {
        dayBtn.classList.add("is-selected-end");
        dayBtn.setAttribute("aria-selected", "true");
      }

      // Range highlighting: either between start and end, or between start and hover
      const effectiveEnd = selectedEnd || (hoverDate && hoverDate >= selectedStart ? hoverDate : null);
      if (selectedStart && effectiveEnd && iso > selectedStart && iso < effectiveEnd) {
        dayBtn.classList.add("is-in-range");
      }

      grid.appendChild(dayBtn);
    }

    // Update summary text
    if (!selectedStart) {
      summary.textContent = "Select start date";
      applyBtn.disabled = true;
    } else if (!selectedEnd) {
      summary.textContent = `From ${formatRangeLabel(selectedStart, selectedStart)} · Select end date`;
      applyBtn.disabled = true;
    } else {
      const span = Math.round((parseIsoDate(selectedEnd) - parseIsoDate(selectedStart)) / DAY_MS) + 1;
      summary.textContent = `${formatRangeLabel(selectedStart, selectedEnd)} (${span} day${span === 1 ? "" : "s"})`;
      applyBtn.disabled = false;
    }
  }

  // --- Popover Positioning -------------------------------------------------
  function updatePosition() {
    if (popover.hidden) return;
    const rect = anchor.getBoundingClientRect();
    const viewportWidth = typeof window !== "undefined" ? window.innerWidth : 360;
    const viewportHeight = typeof window !== "undefined" ? window.innerHeight : 640;
    const popoverWidth = Math.min(320, Math.max(280, viewportWidth - 24));

    let left = rect.right - popoverWidth;
    if (left < 12) left = 12;
    if (left + popoverWidth > viewportWidth - 12) {
      left = Math.max(12, viewportWidth - popoverWidth - 12);
    }

    const popoverHeight = popover.offsetHeight || 360;
    let top = rect.bottom + 8;
    if (top + popoverHeight > viewportHeight - 12 && rect.top - popoverHeight - 8 >= 12) {
      top = rect.top - popoverHeight - 8;
    }
    if (top < 12) top = 12;

    popover.style.top = `${top}px`;
    popover.style.left = `${left}px`;
    popover.style.width = `${popoverWidth}px`;
  }

  // --- State & Lifecycle ---------------------------------------------------
  function open() {
    if (!popover.hidden) return;
    selectedStart = appliedStart;
    selectedEnd = appliedEnd;
    hoverDate = null;
    if (selectedStart) {
      const parsed = parseIsoDate(selectedStart);
      if (parsed) {
        viewYear = parsed.getUTCFullYear();
        viewMonth = parsed.getUTCMonth();
      }
    }
    render();
    popover.hidden = false;
    backdrop.hidden = false;
    anchor.setAttribute("aria-expanded", "true");
    updatePosition();
    applyBtn.focus();
  }

  function close({ restore = true } = {}) {
    if (popover.hidden) return;
    if (restore) {
      selectedStart = appliedStart;
      selectedEnd = appliedEnd;
    }
    popover.hidden = true;
    backdrop.hidden = true;
    anchor.setAttribute("aria-expanded", "false");
    anchor.focus();
  }

  function toggle() {
    if (popover.hidden) open();
    else close();
  }

  function setRange({ startDate, endDate } = {}) {
    selectedStart = startDate || null;
    selectedEnd = endDate || null;
    appliedStart = selectedStart;
    appliedEnd = selectedEnd;
    render();
  }

  function clearRange() {
    setRange({ startDate: null, endDate: null });
  }

  // --- Event Listeners -----------------------------------------------------
  prevBtn.addEventListener("click", () => {
    viewMonth--;
    if (viewMonth < 0) {
      viewMonth = 11;
      viewYear--;
    }
    render();
  });

  nextBtn.addEventListener("click", () => {
    viewMonth++;
    if (viewMonth > 11) {
      viewMonth = 0;
      viewYear++;
    }
    render();
  });

  grid.addEventListener("click", (event) => {
    const dayBtn = event.target.closest("button.admin-calendar-day");
    if (!dayBtn || dayBtn.disabled) return;
    const clickedIso = dayBtn.dataset.date;

    if (!selectedStart || (selectedStart && selectedEnd)) {
      selectedStart = clickedIso;
      selectedEnd = null;
    } else if (selectedStart && !selectedEnd) {
      if (clickedIso < selectedStart) {
        selectedStart = clickedIso;
        selectedEnd = null;
      } else {
        selectedEnd = clickedIso;
      }
    }
    render();
  });

  grid.addEventListener("pointerover", (event) => {
    const dayBtn = event.target.closest("button.admin-calendar-day");
    if (!dayBtn || !selectedStart || selectedEnd) return;
    const iso = dayBtn.dataset.date;
    if (iso && iso >= selectedStart && iso !== hoverDate) {
      hoverDate = iso;
      render();
    }
  });

  grid.addEventListener("pointerleave", () => {
    if (hoverDate) {
      hoverDate = null;
      render();
    }
  });

  applyBtn.addEventListener("click", () => {
    if (!selectedStart || !selectedEnd) return;
    appliedStart = selectedStart;
    appliedEnd = selectedEnd;
    close({ restore: false });
    onApply({ startDate: appliedStart, endDate: appliedEnd });
  });

  resetBtn.addEventListener("click", () => {
    clearRange();
    close({ restore: false });
    onReset();
  });

  cancelBtn.addEventListener("click", () => {
    close({ restore: true });
  });

  backdrop.addEventListener("click", () => {
    close({ restore: true });
  });

  document.addEventListener("pointerdown", (event) => {
    if (popover.hidden) return;
    if (popover.contains(event.target) || anchor.contains(event.target) || backdrop.contains(event.target)) {
      return;
    }
    close({ restore: true });
  });

  document.addEventListener("keydown", (event) => {
    if (popover.hidden) return;
    if (event.key === "Escape") {
      event.preventDefault();
      close({ restore: true });
    }
  });

  window.addEventListener("resize", updatePosition);
  window.addEventListener("scroll", updatePosition, { passive: true });

  anchor.addEventListener("click", toggle);

  render();

  return {
    open,
    close,
    toggle,
    setRange,
    clearRange,
    isOpen: () => !popover.hidden,
    destroy() {
      popover.remove();
      backdrop.remove();
      window.removeEventListener("resize", updatePosition);
      window.removeEventListener("scroll", updatePosition);
    },
  };
}
