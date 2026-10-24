/**
 * The Searches tab (R41, R87): saved searches (`GET`/`POST /hunter/searches`,
 * `PATCH` and `DELETE /hunter/searches/{id}`). The list comes first, each row
 * in words (criteria, paused or active, last match as a date); "New search"
 * is a collapsible <details>. Edit turns a row into a prefilled form whose
 * Save sends only the fields that changed. No form carries a base resume.
 *
 * Phase 2: each search names the public job boards Hunter polls (a boards
 * editor in both forms, the token checked against the server's pattern), a
 * minimum salary, "require a pay range" and "hide ghost jobs". Each row shows
 * its polling status from `GET /hunter/discovery/status` - boards, last and
 * next check, jobs found in 24 hours, the last error in words - and a
 * "Poll now" button (`POST /hunter/searches/{id}/poll-now`). A search with no
 * boards says so and opens its editor at the boards.
 *
 * Phase 3 (R118, R125): "Only employers with an H-1B sponsorship record"
 * (`criteria.require_sponsor`), with a note when `GET /hunter/sponsors/status`
 * says no sponsor data is loaded, so the filter does nothing yet.
 */

import { API_BASE } from "../analytics.js";
import { el, badge, card, failureCard, formatDate, icon, skeleton } from "../admin-ui.js";
import {
  MESSAGES,
  announce,
  busy,
  button,
  confirmFirst,
  field,
  input,
  isDenied,
  nextId,
  select,
  send,
  showMessage,
  splitList,
} from "./hunter-api.js";
import { dismissibleNote, emptyWithAdd } from "./hunter-ui.js";
import { BOARD_ATS, BOARD_REGIONS, DISCOVERY_ERRORS, WORKPLACE_TYPES, label, workplaceLabel } from "./hunter-labels.js";

export const NOTE =
  "Searches describe the jobs you want. Hunter checks the job boards each search names and scores every job you add.";

/** "120,000 USD" as the visitor's locale writes it ("$120,000"). */
function formatSalary(amount, currency) {
  if (currency) {
    try {
      return new Intl.NumberFormat(undefined, { style: "currency", currency, maximumFractionDigits: 0 }).format(amount);
    } catch {
      // An unknown currency code: fall through to the plain number.
    }
  }
  return `${Number(amount).toLocaleString()}${currency ? ` ${currency}` : ""}`;
}

const joinOr = (items) => items.join(" or ");

/** A search's criteria in words, one clause per criterion. */
export function describeCriteria(criteria = {}) {
  const parts = [];
  if (criteria.roles?.length) parts.push(`Roles: ${criteria.roles.join(", ")}`);
  if (criteria.keywords?.length) parts.push(`Keywords: ${criteria.keywords.join(", ")}`);
  if (criteria.locations?.length) parts.push(`In ${joinOr(criteria.locations)}`);
  if (criteria.workplace_types?.length) parts.push(joinOr(criteria.workplace_types.map((type) => workplaceLabel(type))));
  if (criteria.min_salary) parts.push(`From ${formatSalary(criteria.min_salary, criteria.salary_currency)}`);
  if (criteria.require_salary) parts.push("Pay range shown");
  if (criteria.require_sponsor) parts.push("H-1B sponsors only");
  if (criteria.exclude_keywords?.length) parts.push(`Excluding ${criteria.exclude_keywords.join(", ")}`);
  return parts.join(" · ") || "Any job";
}

/** The criteria a form edits, in one fixed shape, so two can be compared.
 *  Keys the form does not edit (employment types, seniority) pass through. */
function normalCriteria(criteria = {}) {
  return {
    ...criteria,
    roles: criteria.roles || [],
    keywords: criteria.keywords || [],
    exclude_keywords: criteria.exclude_keywords || [],
    locations: criteria.locations || [],
    workplace_types: Object.keys(WORKPLACE_TYPES).filter((type) => (criteria.workplace_types || []).includes(type)),
    min_salary: criteria.min_salary ?? null,
    salary_currency: criteria.salary_currency || null,
    boards: (criteria.boards || []).map((board) => ({ ats: board.ats, token: board.token, region: board.region || "global" })),
    hide_ghost: criteria.hide_ghost ?? true,
    require_salary: criteria.require_salary ?? false,
    require_sponsor: criteria.require_sponsor ?? false,
  };
}

const sameCriteria = (a, b) => {
  const left = normalCriteria(a);
  const right = normalCriteria(b);
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  return [...keys].every((key) => JSON.stringify(left[key] ?? null) === JSON.stringify(right[key] ?? null));
};

/** The token rule `SearchBoard.token` enforces (`BOARD_TOKEN_PATTERN`). */
export const BOARD_TOKEN = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;
/** `MAX_SEARCH_BOARDS`. */
export const MAX_BOARDS = 50;
const REGIONAL = new Set(["lever"]);

/**
 * The boards editor: one fieldset per board (type, token, and a region for
 * Greenhouse and Lever), "Add a job board" up to 50, Remove per row. Returns
 * { node, addButton, read() } where `read()` is the boards list, or null
 * after marking and focusing the first bad token.
 */
function boardsEditor(initial, idBase) {
  const group = el("fieldset", "hunter-fieldset hunter-boards");
  group.id = `${idBase}-boards`;
  group.appendChild(el("legend", "hunter-label", "Job boards"));
  const hint = el(
    "p",
    "hunter-hint",
    "Public boards on Greenhouse, Lever or Ashby. The token is the company's name in the board's address, such as acme in boards.greenhouse.io/acme."
  );
  hint.id = `${idBase}-boards-hint`;
  const list = el("div", "hunter-board-rows");
  const error = el("div", "hunter-msg-slot");
  const add = button("Add a job board", { iconName: "plus" });
  add.classList.add("hunter-board-add");
  const limit = el("p", "hunter-hint", `At most ${MAX_BOARDS} boards.`);
  limit.hidden = true;
  group.append(hint, list, error, add, limit);
  const rows = [];

  function renumber() {
    rows.forEach((row, index) => {
      row.legend.textContent = `Board ${index + 1}`;
      row.remove.setAttribute("aria-label", `Remove board ${index + 1}`);
    });
    const full = rows.length >= MAX_BOARDS;
    add.disabled = full;
    limit.hidden = !full;
  }

  function addRow(board = {}) {
    if (rows.length >= MAX_BOARDS) return null;
    const node = el("fieldset", "hunter-fieldset hunter-board-row");
    const legend = el("legend", "hunter-label");
    const ats = select(Object.entries(BOARD_ATS), board.ats || "greenhouse", { name: "board_ats" });
    const token = input("text", {
      name: "board_token",
      value: board.token || "",
      maxlength: 100,
      autocomplete: "off",
      spellcheck: "false",
      autocapitalize: "off",
    });
    const region = select(Object.entries(BOARD_REGIONS), board.region || "global", { name: "board_region" });
    const regionField = field("Region", region);
    const remove = button("Remove", { iconName: "times" });
    const sync = () => {
      const regional = REGIONAL.has(ats.value);
      regionField.hidden = !regional;
      if (!regional) region.value = "global";
    };
    ats.addEventListener("change", sync);
    sync();
    node.append(legend, field("Board type", ats), field("Token", token, { hint: "Letters, digits, - and _." }), regionField, remove);
    const row = { node, legend, ats, token, region, remove };
    remove.addEventListener("click", () => {
      const at = rows.indexOf(row);
      rows.splice(at, 1);
      node.remove();
      renumber();
      (rows[at]?.ats || rows[at - 1]?.ats || add).focus();
    });
    rows.push(row);
    list.appendChild(node);
    renumber();
    return row;
  }

  for (const board of initial || []) addRow(board);
  add.addEventListener("click", () => addRow()?.ats.focus());

  function read() {
    showMessage(error, "");
    for (const row of rows) row.token.removeAttribute("aria-invalid");
    const boards = [];
    for (const row of rows) {
      const token = row.token.value.trim();
      let problem = null;
      if (!token) problem = "Enter the board's token, or remove the row.";
      else if (!BOARD_TOKEN.test(token)) {
        problem = "A token uses only letters, digits, - and _, starts with a letter or digit, and is at most 100 characters: copy it from the board's address.";
      }
      if (problem) {
        row.token.setAttribute("aria-invalid", "true");
        showMessage(error, `${row.legend.textContent}: ${problem}`, "error");
        row.token.focus();
        return null;
      }
      boards.push({ ats: row.ats.value, token, region: REGIONAL.has(row.ats.value) ? row.region.value : "global" });
    }
    return boards;
  }

  return { node: group, addButton: add, read };
}

/**
 * The create and edit form. `search` prefills it and adds the Paused and
 * Auto-queue switches. `onSubmit({ form, name, criteria, auto_queue, paused,
 * showError })` runs under `busy()` on the submit button; `showError(result)`
 * puts `search_name_taken` on the name field and anything else above Save.
 */
function searchForm({ search = null, submitText, onSubmit, onCancel = null, sponsorData = null }) {
  const form = el("form", "hunter-form hunter-grid hunter-search-form");
  form.noValidate = true;
  const crit = normalCriteria(search?.criteria);
  const idBase = nextId("hunter-search");

  const name = input("text", { name: "name", value: search?.name ?? "", required: true, maxlength: 80, autocomplete: "off" });
  const roles = input("text", { name: "roles", value: crit.roles.join(", "), autocomplete: "off", placeholder: "Data engineer, Analytics engineer" });
  const keywords = input("text", { name: "keywords", value: crit.keywords.join(", "), autocomplete: "off", placeholder: "Spark, Kafka" });
  const exclude = input("text", { name: "exclude_keywords", value: crit.exclude_keywords.join(", "), autocomplete: "off" });
  const locations = input("text", { name: "locations", value: crit.locations.join(", "), autocomplete: "off", placeholder: "London, Remote EU" });
  const salary = input("number", { name: "min_salary", value: crit.min_salary ?? "", min: 0, max: 10000000, step: 1000, inputmode: "numeric" });
  const currency = input("text", { name: "salary_currency", value: crit.salary_currency ?? "", maxlength: 3, autocomplete: "off", placeholder: "USD" });
  const maxNew = input("number", {
    name: "max_new_per_day",
    value: search?.max_new_per_day ?? "",
    min: 1,
    max: 50,
    step: 1,
    inputmode: "numeric",
  });

  const nameError = el("div", "hunter-msg-slot");
  nameError.id = `${idBase}-name-error`;
  const nameField = field("Name", name);
  name.setAttribute("aria-describedby", nameError.id);
  nameField.appendChild(nameError);

  const workplaces = el("fieldset", "hunter-fieldset hunter-inline-checks");
  workplaces.appendChild(el("legend", "hunter-label", "Workplace"));
  const boxes = Object.keys(WORKPLACE_TYPES).map((value) => {
    const box = el("input");
    box.type = "checkbox";
    box.name = "workplace_types";
    box.value = value;
    box.checked = crit.workplace_types.includes(value);
    box.id = `${idBase}-${value}`;
    const label = el("label", "hunter-check-label", workplaceLabel(value));
    label.htmlFor = box.id;
    const row = el("span", "hunter-check");
    row.append(box, label);
    workplaces.appendChild(row);
    return box;
  });

  const boards = boardsEditor(crit.boards, idBase);
  const filters = el("fieldset", "hunter-fieldset hunter-inline-checks hunter-search-filters");
  filters.appendChild(el("legend", "hunter-label", "Filters"));
  const filter = (key, text, help, checked) => {
    const box = el("input");
    box.type = "checkbox";
    box.name = key;
    box.checked = checked;
    box.id = `${idBase}-${key}`;
    const labelNode = el("label", "hunter-check-label", text);
    labelNode.htmlFor = box.id;
    const note = el("span", "hunter-hint", help);
    note.id = `${box.id}-hint`;
    box.setAttribute("aria-describedby", note.id);
    const row = el("span", "hunter-check hunter-check--hinted");
    row.append(box, labelNode, note);
    filters.appendChild(row);
    return box;
  };
  const hideGhost = filter(
    "hide_ghost",
    "Hide jobs that look like they are not really open",
    "Postings that stay up for months or are reposted again and again are left off your board.",
    crit.hide_ghost
  );
  const requireSalary = filter(
    "require_salary",
    "Only jobs that show a pay range",
    "Postings with no salary are left off your board, even when you set no minimum.",
    crit.require_salary
  );
  const requireSponsor = filter(
    "require_sponsor",
    "Only employers with an H-1B sponsorship record",
    "Jobs at employers with no H-1B approval or certified LCA in the public USCIS and DOL data are left off your board. " +
      "The data can be incomplete, and a link you add yourself is always kept.",
    crit.require_sponsor
  );
  if (sponsorData && sponsorData.data_loaded === false) {
    // R118: with no sponsor data loaded the server ignores the filter.
    const empty = el("span", "hunter-hint hunter-sponsor-empty", "No sponsor data is loaded on this server yet, so this filter does nothing for now.");
    empty.id = `${requireSponsor.id}-empty`;
    requireSponsor.setAttribute("aria-describedby", `${requireSponsor.id}-hint ${empty.id}`);
    requireSponsor.parentNode.appendChild(empty);
  }

  form.append(
    nameField,
    field("Roles", roles, { hint: "Separate with commas." }),
    field("Keywords", keywords, { hint: "Separate with commas." }),
    field("Exclude keywords", exclude, { hint: "Jobs that mention these score lower." }),
    field("Locations", locations),
    field("Minimum salary", salary, { hint: "Jobs whose pay range tops out below this are left off your board." }),
    field("Currency", currency, { hint: "Three letters, such as USD." }),
    field("Jobs per day", maxNew, { hint: "At most 50 new jobs saved per day from this search. Leave blank for no limit." }),
    workplaces,
    filters,
    boards.node
  );

  let paused = null;
  let autoQueue = null;
  if (search) {
    const switches = el("fieldset", "hunter-fieldset hunter-inline-checks");
    switches.appendChild(el("legend", "hunter-label", "Status"));
    const toggle = (labelText, checked, key) => {
      const box = el("input");
      box.type = "checkbox";
      box.name = key;
      box.checked = checked;
      box.id = `${idBase}-${key}`;
      const label = el("label", "hunter-check-label", labelText);
      label.htmlFor = box.id;
      const row = el("span", "hunter-check");
      row.append(box, label);
      switches.appendChild(row);
      return box;
    };
    paused = toggle("Paused (not used to score jobs)", Boolean(search.paused_at), "paused");
    autoQueue = toggle("Auto-queue matches found on job boards", Boolean(search.auto_queue), "auto_queue");
    form.appendChild(switches);
  }

  const formError = el("div", "hunter-msg-slot");
  const actions = el("div", "hunter-action-row");
  const save = button(submitText, { variant: "primary", iconName: "check", type: "submit" });
  actions.appendChild(save);
  if (onCancel) {
    const cancel = button("Cancel", { iconName: "times" });
    cancel.addEventListener("click", onCancel);
    actions.appendChild(cancel);
  }
  form.append(formError, actions);

  form.addEventListener("submit", (event) => {
    event.preventDefault();
    showMessage(nameError, "");
    showMessage(formError, "");
    name.removeAttribute("aria-invalid");
    if (!name.value.trim()) {
      name.setAttribute("aria-invalid", "true");
      showMessage(nameError, "Give the search a name.", "error");
      name.focus();
      return;
    }
    const boardList = boards.read();
    if (!boardList) return;
    const criteria = {
      ...crit,
      roles: splitList(roles.value),
      keywords: splitList(keywords.value),
      exclude_keywords: splitList(exclude.value),
      locations: splitList(locations.value),
      workplace_types: boxes.filter((box) => box.checked).map((box) => box.value),
      min_salary: salary.value === "" ? null : Number(salary.value),
      salary_currency: currency.value.trim() ? currency.value.trim().toUpperCase() : null,
      boards: boardList,
      hide_ghost: hideGhost.checked,
      require_salary: requireSalary.checked,
      require_sponsor: requireSponsor.checked,
    };
    const maxNewVal = maxNew.value.trim();
    const maxNewPerDay = maxNewVal === "" ? null : Number(maxNewVal);
    busy(save, () =>
      onSubmit({
        form,
        name: name.value.trim(),
        criteria,
        max_new_per_day: maxNewPerDay,
        auto_queue: autoQueue ? autoQueue.checked : undefined,
        paused: paused ? paused.checked : undefined,
        showError: (result) => {
          if (result.code === "search_name_taken") {
            name.setAttribute("aria-invalid", "true");
            showMessage(nameError, MESSAGES.search_name_taken, "error");
            name.focus();
          } else {
            showMessage(formError, result.message, "error");
          }
        },
      })
    );
  });
  return { form, name, boardsAdd: boards.addButton };
}

/** `ctx`: { onDenied } */
export function createSearches(root, ctx = {}) {
  let seq = 0;
  let newOpen = false;
  // `GET /hunter/sponsors/status`; null when it failed (no note is shown).
  let sponsorData = null;

  /** Runs one request; a refusal hands over to the gate, any other failure
   *  is shown in `slot` (or by `onError`). Resolves to the result when ok. */
  async function request(url, init, slot, onError = null) {
    const result = await send(url, init);
    if (isDenied(result)) {
      ctx.onDenied?.();
      return null;
    }
    if (!result.ok) {
      if (onError) onError(result);
      else showMessage(slot, result.message, "error");
      return null;
    }
    return result;
  }

  function createDetails() {
    const details = el("details", "hunter-details hunter-searches-new");
    details.open = newOpen;
    details.addEventListener("toggle", () => {
      newOpen = details.open;
    });
    const summary = el("summary");
    summary.append(icon("plus"), " New search");
    details.appendChild(summary);
    const { form } = searchForm({
      sponsorData,
      submitText: "Save search",
      onSubmit: async ({ form: node, name, criteria, max_new_per_day: maxNewPerDay, showError }) => {
        const body = { name, criteria: Object.fromEntries(Object.entries(criteria).filter(([, value]) => value !== null)) };
        if (maxNewPerDay !== null && maxNewPerDay !== undefined) {
          body.max_new_per_day = maxNewPerDay;
        }
        const result = await request(`${API_BASE}/hunter/searches`, { method: "POST", json: body, form: node }, null, showError);
        if (!result) return;
        newOpen = false;
        announce(`Saved “${name}”.`, "ok");
        await load();
      },
    });
    details.appendChild(form);
    return details;
  }

  function editRow(search, row, view, editButton, { atBoards = false } = {}) {
    const restore = () => {
      row.replaceChildren(...view);
      editButton.focus();
    };
    const { form, name, boardsAdd } = searchForm({
      sponsorData,
      search,
      submitText: "Save changes",
      onCancel: restore,
      onSubmit: async ({ form: node, name: newName, criteria, max_new_per_day: maxNewPerDay, auto_queue: autoQueue, paused, showError }) => {
        const body = {};
        if (newName !== search.name) body.name = newName;
        if (!sameCriteria(criteria, search.criteria)) body.criteria = criteria;
        if (maxNewPerDay !== (search.max_new_per_day ?? null)) body.max_new_per_day = maxNewPerDay;
        if (autoQueue !== Boolean(search.auto_queue)) body.auto_queue = autoQueue;
        if (paused !== Boolean(search.paused_at)) body.paused = paused;
        if (!Object.keys(body).length) {
          restore();
          announce("Nothing changed.");
          return;
        }
        const url = `${API_BASE}/hunter/searches/${encodeURIComponent(search.id)}`;
        const result = await request(url, { method: "PATCH", json: body, form: node }, null, showError);
        if (!result) return;
        announce(`Updated “${newName}”.`, "ok");
        if (!(await load())) return;
        const updated = [...root.querySelectorAll(".hunter-search")].find((node) => node.dataset.searchId === String(search.id));
        updated?.querySelector(".hunter-search-edit")?.focus();
      },
    });
    form.setAttribute("aria-label", `Edit ${search.name}`);
    row.replaceChildren(form);
    if (atBoards) {
      boardsAdd.scrollIntoView?.({ block: "center" });
      boardsAdd.focus();
    } else {
      name.focus();
    }
  }

  /** The row's polling status, in words: chips plus the last error's help. */
  function statusLine(search, status, openBoards) {
    const wrap = el("div", "hunter-search-status");
    const count = status ? Number(status.boards || 0) : (search.criteria?.boards || []).length;
    if (!count) {
      const none = el("p", "hunter-hint", "No job boards: Hunter only scores the jobs you add.");
      const go = button("Add a job board", { iconName: "plus", label: `Add a job board to ${search.name}` });
      go.addEventListener("click", openBoards);
      wrap.append(none, go);
      return wrap;
    }
    const chips = el("div", "hunter-search-chips");
    chips.appendChild(badge(`${count} ${count === 1 ? "board" : "boards"}`, "info"));
    if (!status) {
      chips.appendChild(badge("Polling status unavailable", "muted"));
      wrap.appendChild(chips);
      return wrap;
    }
    chips.appendChild(
      badge(status.last_polled_at ? `Last checked ${formatDate(status.last_polled_at, { short: true })}` : "Not checked yet", "muted")
    );
    if (status.next_poll_at && !search.paused_at) {
      chips.appendChild(badge(`Next check ${formatDate(status.next_poll_at, { short: true })}`, "muted"));
    }
    const today = Number(status.found_today || 0);
    const cap = status.daily_cap ?? search.max_new_per_day;
    chips.appendChild(
      badge(cap != null ? `${today} of ${cap} today` : `${today} today`, today ? "ok" : "muted")
    );
    const found = Number(status.found_last_24h || 0);
    chips.appendChild(badge(`${found} found in the last 24 hours`, found ? "ok" : "muted"));
    wrap.appendChild(chips);
    if (status.last_error) {
      const known = Object.hasOwn(DISCOVERY_ERRORS, status.last_error) ? DISCOVERY_ERRORS[status.last_error] : null;
      chips.appendChild(badge(label(DISCOVERY_ERRORS, status.last_error), "danger", "triangle-exclamation"));
      if (known) wrap.appendChild(el("p", "hunter-hint", known.help));
    }
    return wrap;
  }

  function searchRow(search, status) {
    const row = el("li", "hunter-list-item hunter-search");
    row.dataset.searchId = search.id;
    const text = el("div", "hunter-list-text");
    const title = el("span", "hunter-list-title", search.name);
    title.appendChild(search.paused_at ? badge("Paused", "warn") : badge("Active", "ok"));
    if (search.auto_queue) title.appendChild(badge("Auto-queue"));
    text.append(
      title,
      el("span", "hunter-search-criteria", describeCriteria(search.criteria)),
      el(
        "span",
        "hunter-hint",
        search.last_matched_at ? `Last matched ${formatDate(search.last_matched_at, { time: false })}` : "Not matched yet"
      )
    );

    const slot = el("div", "hunter-msg-slot");
    const actions = el("div", "hunter-action-row");
    const pausedNow = Boolean(search.paused_at);
    const boardCount = status ? Number(status.boards || 0) : (search.criteria?.boards || []).length;
    let poll = null;
    if (boardCount && !pausedNow) {
      poll = button("Poll now", { iconName: "rotate-right", label: `Poll ${search.name} now` });
      poll.addEventListener("click", () =>
        busy(poll, async () => {
          showMessage(slot, "");
          const url = `${API_BASE}/hunter/searches/${encodeURIComponent(search.id)}/poll-now`;
          const result = await request(url, { method: "POST" }, slot);
          if (!result) return;
          const when = result.data?.next_poll_at ? formatDate(result.data.next_poll_at, { short: true }) : null;
          const text = when ? `Hunter checks “${search.name}” next at ${when}.` : `Hunter checks “${search.name}” soon.`;
          showMessage(slot, text, "ok");
          announce(text, "ok");
        })
      );
    }
    const toggle = button(pausedNow ? "Resume" : "Pause", {
      iconName: pausedNow ? "play" : "pause",
      label: `${pausedNow ? "Resume" : "Pause"} ${search.name}`,
    });
    toggle.addEventListener("click", () =>
      busy(toggle, async () => {
        showMessage(slot, "");
        const url = `${API_BASE}/hunter/searches/${encodeURIComponent(search.id)}`;
        if (!(await request(url, { method: "PATCH", json: { paused: !pausedNow } }, slot))) return;
        announce(pausedNow ? `Resumed “${search.name}”.` : `Paused “${search.name}”.`, "ok");
        await load();
      })
    );

    const edit = button("Edit", { iconName: "pen", label: `Edit ${search.name}` });
    edit.classList.add("hunter-search-edit");

    const del = button("Delete", { variant: "danger", iconName: "trash-can", label: `Delete ${search.name}` });
    del.addEventListener("click", async () => {
      showMessage(slot, "");
      const confirmed = await confirmFirst({
        title: `Delete “${search.name}”?`,
        body: "The saved search goes. Jobs already on your board stay.",
        confirmLabel: "Delete search",
      });
      if (!confirmed) return;
      await busy(del, async () => {
        const url = `${API_BASE}/hunter/searches/${encodeURIComponent(search.id)}`;
        if (!(await request(url, { method: "DELETE" }, slot))) return;
        announce(`Deleted “${search.name}”.`, "ok");
        await load();
      });
    });

    if (poll) actions.appendChild(poll);
    actions.append(toggle, edit, del);
    const discovery = statusLine(search, status, () => editRow(search, row, view, edit, { atBoards: true }));
    text.appendChild(discovery);
    row.append(text, actions, slot);
    const view = [...row.childNodes];
    edit.addEventListener("click", () => editRow(search, row, view, edit));
    return row;
  }

  function render(items, statuses) {
    const note = el("p", "hunter-searches-note");
    note.setAttribute("role", "note");
    note.append(icon("circle-info"), el("span", "hunter-note-text", NOTE));
    dismissibleNote(note, "searches");

    const { node, body } = card({ title: "Saved searches", iconName: "magnifying-glass", meta: String(items.length) });
    // R22: New search follows the list, closed until asked for.
    const details = createDetails();
    if (!items.length) {
      body.appendChild(emptyWithAdd("No saved searches yet.", "magnifying-glass", "Add a search", details));
    } else {
      const list = el("ul", "hunter-list hunter-searches-list");
      for (const search of items) list.appendChild(searchRow(search, statuses ? statuses.get(String(search.id)) || null : null));
      body.appendChild(list);
    }
    root.replaceChildren(note, node, details);
  }

  async function load() {
    const mine = ++seq;
    if (!root.childNodes.length) root.replaceChildren(skeleton(3));
    const [result, discovery, sponsors] = await Promise.all([
      send(`${API_BASE}/hunter/searches`),
      send(`${API_BASE}/hunter/discovery/status`),
      send(`${API_BASE}/hunter/sponsors/status`),
    ]);
    if (mine !== seq) return false;
    if (isDenied(result) || isDenied(discovery)) {
      clear();
      ctx.onDenied?.();
      return false;
    }
    if (!result.ok) {
      root.replaceChildren(failureCard("Saved searches", "magnifying-glass", () => load()));
      return false;
    }
    // A failed sponsor status only drops the "no data loaded" note.
    sponsorData = sponsors.ok ? sponsors.data || null : null;
    // A failed status only drops the chips: the searches are the page.
    const statuses = discovery.ok
      ? new Map((discovery.data?.items || []).map((item) => [String(item.search_id), item]))
      : null;
    render(result.data?.items || [], statuses);
    return true;
  }

  function clear() {
    seq += 1;
    newOpen = false;
    root.replaceChildren();
  }

  return { load, clear };
}
