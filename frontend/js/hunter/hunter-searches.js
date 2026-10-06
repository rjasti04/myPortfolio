/**
 * The Searches tab (R41): saved searches (`GET`/`POST /hunter/searches`,
 * `PATCH` and `DELETE /hunter/searches/{id}`). In Phase 1 an unpaused search
 * only scores the jobs you add; nothing polls job boards, and the note at the
 * top says so. The list comes first, each row in words (criteria, paused or
 * active, last match as a date); "New search" is a collapsible <details>.
 * Edit turns a row into a prefilled form whose Save sends only the fields
 * that changed. No form carries a base resume: it never applies in Phase 1.
 */

import { API_BASE } from "../analytics.js";
import { el, badge, card, emptyState, failureCard, formatDate, icon, skeleton } from "../admin-ui.js";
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
  send,
  showMessage,
  splitList,
} from "./hunter-api.js";
import { WORKPLACE_TYPES, workplaceLabel } from "./hunter-labels.js";

export const NOTE =
  "Searches describe the jobs you want. Hunter uses them to score each job you add. It doesn't check job boards yet.";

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
  };
}

const sameCriteria = (a, b) => {
  const left = normalCriteria(a);
  const right = normalCriteria(b);
  const keys = new Set([...Object.keys(left), ...Object.keys(right)]);
  return [...keys].every((key) => JSON.stringify(left[key] ?? null) === JSON.stringify(right[key] ?? null));
};

/**
 * The create and edit form. `search` prefills it and adds the Paused and
 * Auto-queue switches. `onSubmit({ form, name, criteria, auto_queue, paused,
 * showError })` runs under `busy()` on the submit button; `showError(result)`
 * puts `search_name_taken` on the name field and anything else above Save.
 */
function searchForm({ search = null, submitText, onSubmit, onCancel = null }) {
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

  form.append(
    nameField,
    field("Roles", roles, { hint: "Separate with commas." }),
    field("Keywords", keywords, { hint: "Separate with commas." }),
    field("Exclude keywords", exclude, { hint: "Jobs that mention these score lower." }),
    field("Locations", locations),
    field("Minimum salary", salary),
    field("Currency", currency, { hint: "Three letters, such as USD." }),
    workplaces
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
    autoQueue = toggle("Auto-queue matches (once Hunter checks job boards)", Boolean(search.auto_queue), "auto_queue");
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
    const criteria = {
      ...crit,
      roles: splitList(roles.value),
      keywords: splitList(keywords.value),
      exclude_keywords: splitList(exclude.value),
      locations: splitList(locations.value),
      workplace_types: boxes.filter((box) => box.checked).map((box) => box.value),
      min_salary: salary.value === "" ? null : Number(salary.value),
      salary_currency: currency.value.trim() ? currency.value.trim().toUpperCase() : null,
    };
    busy(save, () =>
      onSubmit({
        form,
        name: name.value.trim(),
        criteria,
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
  return { form, name };
}

/** `ctx`: { onDenied } */
export function createSearches(root, ctx = {}) {
  let seq = 0;
  let newOpen = false;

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
      submitText: "Save search",
      onSubmit: async ({ form: node, name, criteria, showError }) => {
        const body = { name, criteria: Object.fromEntries(Object.entries(criteria).filter(([, value]) => value !== null)) };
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

  function editRow(search, row, view, editButton) {
    const restore = () => {
      row.replaceChildren(...view);
      editButton.focus();
    };
    const { form, name } = searchForm({
      search,
      submitText: "Save changes",
      onCancel: restore,
      onSubmit: async ({ form: node, name: newName, criteria, auto_queue: autoQueue, paused, showError }) => {
        const body = {};
        if (newName !== search.name) body.name = newName;
        if (!sameCriteria(criteria, search.criteria)) body.criteria = criteria;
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
    name.focus();
  }

  function searchRow(search) {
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

    actions.append(toggle, edit, del);
    row.append(text, actions, slot);
    const view = [...row.childNodes];
    edit.addEventListener("click", () => editRow(search, row, view, edit));
    return row;
  }

  function render(items) {
    const note = el("p", "hunter-searches-note");
    note.setAttribute("role", "note");
    note.append(icon("circle-info"), el("span", "", NOTE));

    const { node, body } = card({ title: "Saved searches", iconName: "magnifying-glass", meta: String(items.length) });
    if (!items.length) {
      body.appendChild(emptyState("No saved searches yet. Add one under New search.", "magnifying-glass"));
    } else {
      const list = el("ul", "hunter-list hunter-searches-list");
      for (const search of items) list.appendChild(searchRow(search));
      body.appendChild(list);
    }
    if (!items.length) newOpen = true;
    root.replaceChildren(note, node, createDetails());
  }

  async function load() {
    const mine = ++seq;
    if (!root.childNodes.length) root.replaceChildren(skeleton(3));
    const result = await send(`${API_BASE}/hunter/searches`);
    if (mine !== seq) return false;
    if (isDenied(result)) {
      clear();
      ctx.onDenied?.();
      return false;
    }
    if (!result.ok) {
      root.replaceChildren(failureCard("Saved searches", "magnifying-glass", () => load()));
      return false;
    }
    render(result.data?.items || []);
    return true;
  }

  function clear() {
    seq += 1;
    newOpen = false;
    root.replaceChildren();
  }

  return { load, clear };
}
