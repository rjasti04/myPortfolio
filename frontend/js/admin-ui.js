/**
 * DOM helpers for the aggregate report (admin-overview.js) and the date range
 * picker that the SPA's App activity tab draws; written for the old admin
 * page's tabs, which the React Admin at /admin/ replaced.
 *
 * Every string that could have come from a visitor - an email, a username, a
 * user agent, a terminal command, a page path - reaches the document through
 * `textContent`, never through markup. That is the rule these modules lean
 * on, and the reason there is no `innerHTML` in any admin module.
 */

export function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined && text !== null) node.textContent = text;
  return node;
}

/** A Font Awesome glyph. Only names already in the vendored subset render. */
export function icon(name, className = "") {
  const node = el("i", `fas fa-${name}${className ? ` ${className}` : ""}`);
  node.setAttribute("aria-hidden", "true");
  return node;
}

export function formatNumber(value) {
  return Number(value || 0).toLocaleString();
}

export function formatPercent(ratio, digits = 1) {
  return `${(Number(ratio || 0) * 100).toFixed(digits)}%`;
}

function toDate(value) {
  if (!value) return null;
  // The API's SQLite dev backend returns naive UTC; say so, or the browser
  // reads it as local time and every figure shifts by the visitor's offset.
  const text = String(value);
  const date = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(text) ? text : `${text}Z`);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatDate(value, { time = true, short = false } = {}) {
  const date = toDate(value);
  if (!date) return "—";
  // `short` drops the year: for a lock's end or a grant's start, which are
  // days away at most, the year only makes the line wrap.
  if (short) {
    return date.toLocaleString(
      undefined,
      time
        ? { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }
        : { month: "short", day: "numeric", year: "numeric" },
    );
  }
  return date.toLocaleString(undefined, time ? { dateStyle: "medium", timeStyle: "short" } : { dateStyle: "medium" });
}

/** "5 min ago", with the exact time kept for the title attribute. */
function relativeTime(value, now = Date.now()) {
  const date = toDate(value);
  if (!date) return "—";
  const seconds = Math.round((now - date.getTime()) / 1000);
  if (seconds < 45) return "just now";
  const minutes = Math.round(seconds / 60);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  if (days < 30) return `${days} d ago`;
  return formatDate(value, { time: false });
}

/** A <time> element: relative text, exact time on hover and for AT. */
export function timeCell(value) {
  const date = toDate(value);
  if (!date) return el("span", "admin-muted", "—");
  const node = el("time", "admin-time", relativeTime(value));
  node.dateTime = date.toISOString();
  node.title = formatDate(value);
  return node;
}

/** A small pill. `variant` picks the colour family: admin, superuser, user,
 *  ok, warn, danger, info, new, live, muted. */
export function badge(text, variant = "muted", iconName = null) {
  const node = el("span", `admin-badge admin-badge--${variant}`);
  if (iconName) node.appendChild(icon(iconName));
  node.appendChild(el("span", "", text));
  return node;
}

export function card({ title, iconName = null, meta = null, className = "" } = {}) {
  const node = el("section", `admin-card${className ? ` ${className}` : ""}`);
  // A <div>, not a <header>: styles.css styles the bare `header` element as
  // the site's sticky pill, and a card head would inherit all of it.
  const head = el("div", "admin-card-head");
  const heading = el("h2", "admin-card-title");
  if (iconName) heading.appendChild(icon(iconName));
  heading.appendChild(el("span", "", title));
  head.appendChild(heading);
  if (meta) head.appendChild(typeof meta === "string" ? el("span", "admin-card-meta", meta) : meta);
  const body = el("div", "admin-card-body");
  node.append(head, body);
  return { node, body };
}

/** A card that says it failed. Painting zeroes instead would report a
 *  measurement nobody took. */
export function failureCard(title, iconName, onRetry) {
  const { node, body } = card({ title, iconName, className: "admin-card--error" });
  const message = el("p", "admin-empty admin-empty--error", "Could not load this panel.");
  message.setAttribute("role", "alert");
  body.appendChild(message);
  if (onRetry) {
    const retry = el("button", "admin-btn admin-btn--quiet");
    retry.type = "button";
    retry.append(icon("rotate-right"), el("span", "", "Retry"));
    retry.addEventListener("click", onRetry);
    body.appendChild(retry);
  }
  return node;
}

export function emptyState(text, iconName = "circle-info") {
  const node = el("div", "admin-empty");
  node.append(icon(iconName), el("span", "", text));
  return node;
}

/**
 * A headline figure. Both of the last two options are optional, so every
 * existing caller (Hunter's dashboard among them) is unchanged:
 *
 * - `delta` is a comparison line under the hint: `{ text, trend }`, where
 *   `trend` is "up", "down" or "flat" and only picks the colour - the text
 *   carries the sign, so colour is never the only signal.
 * - `onClick` makes the whole tile a button; `action` is what a screen reader
 *   hears it do, after the figure itself.
 */
export function statTile({
  label,
  value,
  hint = null,
  iconName = null,
  tone = "",
  delta = null,
  onClick = null,
  action = null,
}) {
  const classes = ["admin-kpi", tone ? `admin-kpi--${tone}` : "", onClick ? "admin-kpi--action" : ""];
  const node = el(onClick ? "button" : "div", classes.filter(Boolean).join(" "));
  const head = el("span", "admin-kpi-head");
  if (iconName) {
    const chip = el("span", "admin-kpi-icon");
    chip.setAttribute("aria-hidden", "true");
    chip.appendChild(icon(iconName));
    head.appendChild(chip);
  }
  head.appendChild(el("span", "admin-kpi-label", label));
  if (onClick) head.appendChild(icon("chevron-right", "admin-kpi-go"));
  // Absent measurements read as an em dash, never as zero.
  node.append(head, el("span", "admin-kpi-value", value ?? "—"));
  if (hint) node.appendChild(el("span", "admin-kpi-hint", hint));
  if (delta?.text) {
    node.appendChild(el("span", `admin-kpi-delta admin-kpi-delta--${delta.trend || "flat"}`, delta.text));
  }
  if (onClick) {
    node.type = "button";
    if (action) node.appendChild(el("span", "sr-only", `. ${action}`));
    node.addEventListener("click", onClick);
  }
  return node;
}

/**
 * A ranked list: label and value on one line, a thin bar under them scaled to
 * the largest row (or `peak`, so every page of a paged list shares a scale).
 * `mono` sets identifiers - event types, paths, commands - in the code face;
 * `title` puts a row's full name on hover where `label` shortened it.
 */
export function barList(rows, { label, value, emptyText, detail = null, peak = null, mono = false, title = null }) {
  if (!rows || !rows.length) return emptyState(emptyText);
  const max = Math.max(peak ?? Math.max(...rows.map((row) => Number(value(row)) || 0), 1), 1);
  const list = el("ul", "admin-bars");
  rows.forEach((row) => {
    const amount = Number(value(row)) || 0;
    const item = el("li", "admin-bar");
    const head = el("span", "admin-bar-head");
    const name = el("span", `admin-bar-label${mono ? " admin-bar-label--mono" : ""}`, String(label(row) ?? "unknown"));
    const full = title ? title(row) : null;
    if (full) name.title = full;
    head.append(name, el("span", "admin-bar-value", formatNumber(amount)));
    item.appendChild(head);
    const extra = detail ? detail(row) : null;
    if (extra) item.appendChild(el("span", "admin-bar-detail", extra));
    const track = el("span", "admin-bar-track");
    track.setAttribute("aria-hidden", "true");
    const fill = el("span", "admin-bar-fill");
    fill.style.width = `${amount > 0 ? Math.max(1, (amount / max) * 100) : 0}%`;
    track.appendChild(fill);
    item.appendChild(track);
    list.appendChild(item);
  });
  return list;
}

/**
 * A table whose rows reflow into cards on narrow screens. Each cell carries
 * its column's name in `data-label`, which the stylesheet prints above the
 * value once the header row is hidden.
 *
 * columns: [{ key, label, className?, align? }]
 * cell(row, column) returns a Node, a string or a number.
 */
export function dataTable({ caption, columns, rows, cell, rowKey = null }) {
  const wrap = el("div", "admin-table-wrap");
  const table = el("table", "admin-table");
  table.appendChild(el("caption", "sr-only", caption));
  const head = el("thead");
  const headRow = el("tr");
  columns.forEach((column) => {
    const th = el("th", column.align === "end" ? "is-num" : "", column.label);
    th.scope = "col";
    headRow.appendChild(th);
  });
  head.appendChild(headRow);
  const body = el("tbody");
  rows.forEach((row) => {
    const tr = el("tr");
    if (rowKey) tr.dataset.key = rowKey(row);
    columns.forEach((column) => {
      const td = el("td", [column.className, column.align === "end" ? "is-num" : ""].filter(Boolean).join(" "));
      td.dataset.label = column.label;
      const content = cell(row, column);
      if (content && typeof content === "object" && content.nodeType) td.appendChild(content);
      else td.textContent = content ?? "—";
      tr.appendChild(td);
    });
    body.appendChild(tr);
  });
  table.append(head, body);
  wrap.appendChild(table);
  return wrap;
}

/**
 * Previous / range / Next. `onChange(offset)` receives the new offset.
 * `compact` is the in-card form: the range first, then two icon buttons, so a
 * five-row list is not outweighed by its own paging.
 */
export function pager({ offset, limit, total, noun, onChange, compact = false }) {
  const nav = el("nav", `admin-pager${compact ? " admin-pager--compact" : ""}`);
  nav.setAttribute("aria-label", `${noun} pages`);
  const first = total ? offset + 1 : 0;
  const last = Math.min(offset + limit, total);
  const step = (className, glyph, text, before) => {
    const button = el("button", `admin-btn admin-btn--quiet${className}`);
    button.type = "button";
    if (compact) {
      button.setAttribute("aria-label", `${text} ${noun}`);
      button.title = `${text} ${noun}`;
      button.appendChild(icon(glyph));
    } else if (before) {
      button.append(icon(glyph), el("span", "", text));
    } else {
      button.append(el("span", "", text), icon(glyph));
    }
    return button;
  };
  const previous = step(compact ? " admin-btn--icon" : "", "chevron-left", "Previous", true);
  previous.disabled = offset <= 0;
  previous.addEventListener("click", () => onChange(Math.max(0, offset - limit)));
  const next = step(compact ? " admin-btn--icon" : "", "chevron-right", "Next", false);
  next.disabled = offset + limit >= total;
  next.addEventListener("click", () => onChange(offset + limit));
  const range = el(
    "span",
    "admin-pager-range",
    total ? `${formatNumber(first)}–${formatNumber(last)} of ${formatNumber(total)}` : `No ${noun}`,
  );
  if (compact) {
    const steps = el("span", "admin-pager-steps");
    steps.append(previous, next);
    nav.append(range, steps);
  } else {
    nav.append(previous, range, next);
  }
  return nav;
}

/** A labelled Liquid Glass combobox over a hidden <select>; `onChange(value)` fires on change. */
export function selectField({ id, label, options, value, onChange }) {
  const wrap = el("label", "admin-field");
  wrap.htmlFor = id;
  const labelNode = el("span", "admin-field-label", label);
  labelNode.id = `${id}-label`;
  wrap.appendChild(labelNode);

  const combo = el("div", "admin-combo");
  const select = el("select", "admin-select sr-only");
  select.id = id;
  select.name = id;
  select.tabIndex = -1;
  select.setAttribute("aria-hidden", "true");

  const trigger = el("div", "admin-combo-trigger");
  trigger.id = `${id}-trigger`;
  trigger.tabIndex = 0;
  trigger.setAttribute("role", "combobox");
  trigger.setAttribute("aria-haspopup", "listbox");
  trigger.setAttribute("aria-expanded", "false");
  trigger.setAttribute("aria-controls", `${id}-listbox`);
  trigger.setAttribute("aria-labelledby", labelNode.id);
  const current = el("span", "admin-combo-value");
  trigger.append(current, icon("chevron-down", "admin-combo-arrow"));

  const menu = el("div", "admin-combo-menu");
  menu.id = `${id}-listbox`;
  menu.setAttribute("role", "listbox");
  menu.setAttribute("aria-labelledby", labelNode.id);
  menu.hidden = true;

  options.forEach(([optionValue, text]) => {
    const strValue = String(optionValue);
    const option = el("option", "", text);
    option.value = strValue;
    option.selected = strValue === String(value);
    select.appendChild(option);

    const item = el("div", "admin-combo-item");
    item.tabIndex = -1;
    item.setAttribute("role", "option");
    item.dataset.value = strValue;
    item.append(el("span", "", text), icon("check", "admin-combo-check"));
    menu.appendChild(item);
  });

  const items = () => [...menu.querySelectorAll("[role=option]")];

  function sync() {
    for (const item of items()) {
      const selected = item.dataset.value === String(select.value);
      item.setAttribute("aria-selected", String(selected));
      if (selected) current.textContent = item.firstElementChild?.textContent || "";
    }
  }

  function onOutsidePointerDown(event) {
    if (!wrap.contains(event.target)) close();
  }

  function close({ restoreFocus = false } = {}) {
    if (menu.hidden) return;
    menu.hidden = true;
    trigger.setAttribute("aria-expanded", "false");
    document.removeEventListener("pointerdown", onOutsidePointerDown);
    if (restoreFocus) trigger.focus();
  }

  function open() {
    if (!menu.hidden) return;
    menu.hidden = false;
    trigger.setAttribute("aria-expanded", "true");
    document.addEventListener("pointerdown", onOutsidePointerDown);
    (menu.querySelector('[aria-selected="true"]') || items()[0])?.focus();
  }

  function choose(next) {
    const changed = String(next) !== String(select.value);
    select.value = String(next);
    sync();
    close({ restoreFocus: true });
    if (changed) select.dispatchEvent(new Event("change", { bubbles: true }));
  }

  wrap.addEventListener("click", (event) => {
    if (menu.contains(event.target)) return;
    event.preventDefault();
    if (menu.hidden) open();
    else close({ restoreFocus: true });
  });

  trigger.addEventListener("keydown", (event) => {
    if (["Enter", " ", "ArrowDown", "ArrowUp"].includes(event.key)) {
      event.preventDefault();
      open();
    }
  });

  menu.addEventListener("click", (event) => {
    event.preventDefault();
    event.stopPropagation();
    const item = event.target.closest("[role=option]");
    if (item) choose(item.dataset.value);
  });

  menu.addEventListener("keydown", (event) => {
    const list = items();
    const index = list.indexOf(document.activeElement);
    let next = null;
    if (event.key === "ArrowDown") next = list[(index + 1) % list.length];
    else if (event.key === "ArrowUp") next = list[(index - 1 + list.length) % list.length];
    else if (event.key === "Home") next = list[0];
    else if (event.key === "End") next = list[list.length - 1];
    else if (event.key === "Enter" || event.key === " ") {
      event.preventDefault();
      if (index >= 0) choose(list[index].dataset.value);
      return;
    } else if (event.key === "Escape") {
      event.preventDefault();
      close({ restoreFocus: true });
      return;
    } else if (event.key === "Tab") {
      close();
      return;
    }
    if (!next) return;
    event.preventDefault();
    next.focus();
  });

  select.addEventListener("change", () => {
    sync();
    onChange(select.value);
  });

  sync();
  combo.append(select, trigger, menu);
  wrap.appendChild(combo);
  return wrap;
}

/** A search form: a labelled input and a submit button. */
export function searchField({ id, label, placeholder, value, maxLength = 100, pattern = null, onSubmit }) {
  const form = el("form", "admin-search");
  form.setAttribute("role", "search");
  const labelNode = el("label", "sr-only", label);
  labelNode.htmlFor = id;
  const field = el("div", "admin-search-field");
  const input = el("input", "admin-search-input");
  input.id = id;
  input.type = "search";
  input.name = id;
  input.maxLength = maxLength;
  input.placeholder = placeholder;
  input.value = value || "";
  input.autocomplete = "off";
  input.spellcheck = false;
  if (pattern) input.pattern = pattern;
  field.append(icon("magnifying-glass", "admin-search-icon"), input);
  const submit = el("button", "admin-btn admin-btn--primary", "Search");
  submit.type = "submit";
  form.append(labelNode, field, submit);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    if (pattern && input.value && !input.checkValidity?.()) {
      input.reportValidity?.();
      return;
    }
    onSubmit(input.value.trim());
  });
  return form;
}

/** Placeholder rows while the first answer is in flight. */
export function skeleton(lines = 3) {
  const node = el("div", "admin-skeleton");
  node.setAttribute("aria-hidden", "true");
  for (let index = 0; index < lines; index += 1) node.appendChild(el("span", "admin-skeleton-line"));
  return node;
}
