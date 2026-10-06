/**
 * The Searches tab: saved searches (`GET`/`POST /hunter/searches`, `PATCH`
 * and `DELETE /hunter/searches/{id}`). Features informational banner, searches
 * list first, collapsible new search form, inline PATCH editing, base resume selector,
 * and human workplace labels (R41).
 */

import { API_BASE } from "../analytics.js";
import { el, badge, card, emptyState, failureCard, relativeTime, skeleton } from "../admin-ui.js";
import { armedButton, button, field, input, isDenied, select, send, showMessage, splitList } from "./hunter-api.js";
import { workplaceLabel } from "./hunter-labels.js";

const WORKPLACES = [
  ["remote", "Remote"],
  ["hybrid", "Hybrid"],
  ["onsite", "On-site"],
];

/** One line describing a search's criteria. */
export function describeCriteria(criteria = {}) {
  const parts = [];
  if (criteria.roles?.length) parts.push(criteria.roles.join(" / "));
  if (criteria.keywords?.length) parts.push(`with ${criteria.keywords.join(", ")}`);
  if (criteria.exclude_keywords?.length) parts.push(`without ${criteria.exclude_keywords.join(", ")}`);
  if (criteria.locations?.length) parts.push(`in ${criteria.locations.join(", ")}`);
  if (criteria.workplace_types?.length) {
    parts.push(criteria.workplace_types.map((type) => workplaceLabel(type)).join("/"));
  }
  if (criteria.min_salary) parts.push(`from ${criteria.min_salary.toLocaleString()} ${criteria.salary_currency || ""}`.trim());
  return parts.join(" · ") || "Any role";
}

/** `ctx`: { announce, onDenied } */
export function createSearches(root, ctx) {
  let seq = 0;
  let masterDocs = [];
  const status = el("div", "hunter-msg-slot");

  async function patch(search, body, done) {
    const result = await send(`${API_BASE}/hunter/searches/${search.id}`, { method: "PATCH", json: body });
    if (isDenied(result)) return ctx.onDenied?.();
    if (!result.ok) return showMessage(status, result.message, "error");
    ctx.announce?.(done, "ok");
    return load();
  }

  async function remove(search) {
    const result = await send(`${API_BASE}/hunter/searches/${search.id}`, { method: "DELETE" });
    if (isDenied(result)) return ctx.onDenied?.();
    if (!result.ok) return showMessage(status, result.message, "error");
    ctx.announce?.(`Deleted “${search.name}”.`, "ok");
    return load();
  }

  function createForm() {
    const details = el("details", "hunter-details hunter-searches-add-details");
    details.appendChild(el("summary", "", "New search"));
    const form = el("form", "hunter-form hunter-grid");
    form.noValidate = true;

    const name = input("text", { name: "name", required: true, maxlength: 80, autocomplete: "off" });
    const roles = input("text", { name: "roles", autocomplete: "off", placeholder: "Data engineer, Analytics engineer" });
    const keywords = input("text", { name: "keywords", autocomplete: "off", placeholder: "Spark, Kafka" });
    const exclude = input("text", { name: "exclude_keywords", autocomplete: "off" });
    const locations = input("text", { name: "locations", autocomplete: "off", placeholder: "London, Remote EU" });
    const salary = input("number", { name: "min_salary", min: 0, max: 10000000, step: 1000 });
    const currency = input("text", { name: "salary_currency", maxlength: 3, autocomplete: "off", placeholder: "USD" });

    let masterSelect = null;
    if (masterDocs.length > 0) {
      const options = [["", "Profile default"], ...masterDocs.map((d) => [d.id, d.label || d.filename])];
      masterSelect = select(options, "", { name: "master_document_id" });
    }

    const workplaces = el("fieldset", "hunter-fieldset hunter-inline-checks");
    workplaces.appendChild(el("legend", "hunter-label", "Workplace"));
    const boxes = WORKPLACES.map(([value, text]) => {
      const box = el("input");
      box.type = "checkbox";
      box.value = value;
      box.id = `hunter-search-${value}`;
      const label = el("label", "hunter-check-label", text);
      label.htmlFor = box.id;
      const row = el("span", "hunter-check");
      row.append(box, label);
      workplaces.appendChild(row);
      return box;
    });

    form.append(
      field("Name", name),
      field("Roles", roles, { hint: "Comma-separated." }),
      field("Keywords", keywords),
      field("Exclude keywords", exclude),
      field("Locations", locations),
      field("Minimum salary", salary),
      field("Currency", currency)
    );
    if (masterSelect) {
      form.appendChild(field("Base resume", masterSelect));
    }
    form.append(workplaces, button("Save search", { variant: "primary", iconName: "check", type: "submit" }));

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!name.value.trim()) {
        showMessage(status, "Give the search a name.", "error");
        name.focus();
        return;
      }
      const criteria = {
        roles: splitList(roles.value),
        keywords: splitList(keywords.value),
        exclude_keywords: splitList(exclude.value),
        locations: splitList(locations.value),
        workplace_types: boxes.filter((box) => box.checked).map((box) => box.value),
      };
      if (salary.value) criteria.min_salary = Number(salary.value);
      if (currency.value.trim()) criteria.salary_currency = currency.value.trim().toUpperCase();
      if (masterSelect?.value) criteria.master_document_id = masterSelect.value;

      const result = await send(`${API_BASE}/hunter/searches`, {
        method: "POST",
        json: { name: name.value.trim(), criteria },
      });
      if (isDenied(result)) return ctx.onDenied?.();
      if (!result.ok) return showMessage(status, result.message, "error");
      form.reset();
      ctx.announce?.("Search saved.", "ok");
      await load();
      showMessage(status, "Search saved.", "ok");
    });
    details.appendChild(form);
    return details;
  }

  function editSearchForm(search, host) {
    const form = el("form", "hunter-form hunter-grid");
    form.noValidate = true;
    const crit = search.criteria || {};

    const name = input("text", { name: "name", value: search.name, required: true, maxlength: 80 });
    const roles = input("text", { name: "roles", value: (crit.roles || []).join(", ") });
    const keywords = input("text", { name: "keywords", value: (crit.keywords || []).join(", ") });
    const exclude = input("text", { name: "exclude_keywords", value: (crit.exclude_keywords || []).join(", ") });
    const locations = input("text", { name: "locations", value: (crit.locations || []).join(", ") });
    const salary = input("number", { name: "min_salary", value: crit.min_salary || "" });
    const currency = input("text", { name: "salary_currency", value: crit.salary_currency || "USD" });

    const activeTypes = new Set(crit.workplace_types || []);
    const workplaces = el("fieldset", "hunter-fieldset hunter-inline-checks");
    workplaces.appendChild(el("legend", "hunter-label", "Workplace"));
    const boxes = WORKPLACES.map(([value, text]) => {
      const box = el("input");
      box.type = "checkbox";
      box.value = value;
      box.checked = activeTypes.has(value);
      box.id = `hunter-search-edit-${search.id}-${value}`;
      const label = el("label", "hunter-check-label", text);
      label.htmlFor = box.id;
      const row = el("span", "hunter-check");
      row.append(box, label);
      workplaces.appendChild(row);
      return box;
    });

    const actionRow = el("div", "hunter-action-row");
    const saveBtn = button("Save changes", { variant: "primary", iconName: "check", type: "submit" });
    const cancelBtn = button("Cancel", { iconName: "times" });
    cancelBtn.addEventListener("click", () => host.replaceChildren());
    actionRow.append(saveBtn, cancelBtn);

    form.append(
      field("Name", name),
      field("Roles", roles),
      field("Keywords", keywords),
      field("Exclude keywords", exclude),
      field("Locations", locations),
      field("Minimum salary", salary),
      field("Currency", currency),
      workplaces,
      actionRow
    );

    form.addEventListener("submit", async (e) => {
      e.preventDefault();
      const updatedCriteria = {
        ...crit,
        roles: splitList(roles.value),
        keywords: splitList(keywords.value),
        exclude_keywords: splitList(exclude.value),
        locations: splitList(locations.value),
        workplace_types: boxes.filter((b) => b.checked).map((b) => b.value),
      };
      if (salary.value) updatedCriteria.min_salary = Number(salary.value);
      if (currency.value.trim()) updatedCriteria.salary_currency = currency.value.trim().toUpperCase();

      await patch(search, { name: name.value.trim(), criteria: updatedCriteria }, "Search updated.");
      host.replaceChildren();
    });

    host.replaceChildren(form);
    name.focus();
  }

  function render(items) {
    const banner = el("div", "hunter-notice");
    banner.setAttribute("role", "note");
    banner.append(
      el("strong", "", "Job board checks arrive in Phase 2: "),
      el("span", "", "Saved for later; Hunter doesn't check job boards automatically yet.")
    );

    const { node, body } = card({ title: "Saved searches", iconName: "magnifying-glass", meta: String(items.length) });

    if (!items.length) {
      body.appendChild(emptyState("No saved searches yet. Add criteria below for future monitoring.", "magnifying-glass"));
    } else {
      const list = el("ul", "hunter-list");
      for (const search of items) {
        const row = el("li", "hunter-list-item");
        const text = el("div", "hunter-list-text");
        const title = el("span", "hunter-list-title", search.name);
        if (search.paused_at) title.appendChild(badge("Paused", "muted"));
        if (search.auto_queue) title.appendChild(badge("Auto-queue", "info"));
        text.append(
          title,
          el("span", "hunter-hint", describeCriteria(search.criteria)),
          el("span", "hunter-hint", search.last_matched_at ? `Last match ${relativeTime(search.last_matched_at)}` : "No matches yet")
        );
        const editHost = el("div", "hunter-edit-slot");
        const actions = el("div", "hunter-action-row");
        const toggle = button(search.paused_at ? "Resume" : "Pause", {
          iconName: search.paused_at ? "play" : "pause",
          label: `${search.paused_at ? "Resume" : "Pause"} ${search.name}`,
        });
        toggle.classList.add("admin-btn--sm");
        toggle.addEventListener("click", () =>
          patch(search, { paused: !search.paused_at }, search.paused_at ? "Search resumed." : "Search paused.")
        );
        const editBtn = button("Edit", { iconName: "pen", label: `Edit ${search.name}` });
        editBtn.classList.add("admin-btn--sm");
        editBtn.addEventListener("click", () => editSearchForm(search, editHost));

        const del = armedButton("Delete", "Confirm delete", () => remove(search), { label: `Delete ${search.name}` });
        del.classList.add("admin-btn--sm");
        actions.append(toggle, editBtn, del);
        row.append(text, actions, editHost);
        list.appendChild(row);
      }
      body.appendChild(list);
    }
    // List first, then collapsible createForm()
    root.replaceChildren(banner, status, node, createForm());
  }

  async function load() {
    const mine = ++seq;
    if (!root.childNodes.length) root.replaceChildren(skeleton(3));
    const [result, docsResult] = await Promise.all([
      send(`${API_BASE}/hunter/searches`),
      send(`${API_BASE}/hunter/documents`),
    ]);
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
    if (docsResult.ok) {
      masterDocs = (docsResult.data?.items || []).filter((d) => d.kind === "master_resume");
    }
    render(result.data?.items || []);
    return true;
  }

  function clear() {
    seq += 1;
    showMessage(status, "");
    root.replaceChildren();
  }

  return { load, clear };
}
