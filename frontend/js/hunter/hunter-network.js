/**
 * The Network tab (R122, `#network`): the user's own contacts
 * (`GET`/`POST /hunter/contacts`, `PATCH` and `DELETE /hunter/contacts/{id}`).
 *
 * Top to bottom: a search row (name or company text, a company filter, a
 * "Follow-ups due" chip and "Show archived"), the list - each row in words,
 * with Open, Edit, Archive and Delete - then "Add a contact" and "Import
 * contacts" as collapsible <details>. Open shows the row's interaction log
 * (`GET /hunter/contacts/{id}/interactions`), a "Log interaction" form and
 * "Draft email" with the four templates. A draft opens in a dialog with the
 * server's `mailto:` link, Copy and "Mark as sent" (an `email_sent`
 * interaction). Hunter sends nothing and contacts no one.
 *
 * A LinkedIn address is a plain link the user may open; Hunter never fetches
 * it. Every value the user or the server wrote reaches the page through
 * `textContent`. Nothing is stored in the browser.
 *
 * `filter({ company_key, company })` (the review card's "You know N people
 * at ...") shows only that company's contacts; Clear filter drops it.
 */

import { API_BASE } from "../analytics.js";
import { el, badge, card, emptyState, failureCard, formatDate, icon, skeleton } from "../admin-ui.js";
import {
  announce,
  busy,
  button,
  confirmFirst,
  field,
  input,
  isDenied,
  nextId,
  safeHref,
  select,
  send,
  showMessage,
  splitList,
} from "./hunter-api.js";
import { dismissibleNote, emptyWithAdd } from "./hunter-ui.js";
import {
  CONTACT_IMPORT_ERRORS,
  CONTACT_RELATIONSHIPS,
  DRAFT_TEMPLATES,
  INTERACTION_KINDS,
  label,
} from "./hunter-labels.js";
import { safeMailto } from "./hunter-followups.js";
import { createModal } from "./hunter-stepup.js";

export const NOTE =
  "Your network is the people you add or import. Hunter keeps them here for you, never contacts anyone, and never sends them to the AI. Drafts open in your own mail app.";

export const IMPORT_HINT =
  "A CSV with Hunter's header (name, email, company, title, relationship, linkedin_url, notes) or LinkedIn's Connections.csv export. At most 1 MB and 2,000 rows.";

/** `LinkedInUrl`'s pattern in `server/schemas/hunter_network.py`. */
export const LINKEDIN_URL = /^https:\/\/www\.linkedin\.com\/in\/[A-Za-z0-9_%-]{1,100}\/?$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const MAX_TAGS = 20;
const MAX_TAG = 40;

/** "2026-10-20" in the visitor's own zone, for a date input. */
function localDate(value) {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const pad = (num) => String(num).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

/** A date input's value as an ISO instant (local midnight), or null. */
function dateToIso(value, hour = 0) {
  if (!value) return null;
  const date = new Date(`${value}T${String(hour).padStart(2, "0")}:00:00`);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function isDue(contact, now = Date.now()) {
  if (!contact.next_follow_up_at) return false;
  const at = new Date(contact.next_follow_up_at).getTime();
  return !Number.isNaN(at) && at <= now;
}

function roleLine(contact) {
  const title = (contact.title || "").trim();
  const company = (contact.company_name || "").trim();
  if (title && company) return `${title} at ${company}`;
  return title || company;
}

/** `ctx`: { announce, onDenied } */
export function createNetwork(root, ctx = {}) {
  let seq = 0;
  let loadedOnce = false;
  let state = { q: "", companyKey: "", companyName: "", due: false, archived: false };
  let modal = null;
  let openId = null;
  /** company_key -> company name, from every list seen this session. */
  const companies = new Map();
  const say = (text, tone = "ok") => (ctx.announce || announce)(text, tone);

  function denied() {
    clear();
    ctx.onDenied?.();
  }

  /** One write; a refusal goes into `slot`. Resolves to the result, or null. */
  async function request(url, options, slot, form = null) {
    const result = await send(url, { ...options, form });
    if (isDenied(result)) {
      denied();
      return null;
    }
    if (!result.ok) {
      showMessage(slot, result.message, "error");
      return null;
    }
    return result;
  }

  // --- The contact form ----------------------------------------------------------

  /**
   * Create and edit. `contact` prefills it; Save then sends only what
   * changed, a cleared optional field as `null`. Validation is said under
   * the field it is about, and that field takes focus.
   */
  function contactForm({ contact = null, submitText, onDone, onCancel = null }) {
    const form = el("form", "hunter-form hunter-grid hunter-contact-form");
    form.noValidate = true;
    const idBase = nextId("hunter-contact");
    const name = input("text", {
      name: "full_name",
      value: contact?.full_name ?? "",
      required: true,
      maxlength: 120,
      autocomplete: "off",
    });
    const email = input("email", {
      name: "email",
      value: contact?.email ?? "",
      maxlength: 320,
      autocomplete: "off",
      spellcheck: "false",
    });
    const company = input("text", {
      name: "company_name",
      value: contact?.company_name ?? "",
      maxlength: 200,
      autocomplete: "off",
    });
    const title = input("text", { name: "title", value: contact?.title ?? "", maxlength: 200, autocomplete: "off" });
    const relationship = select(Object.entries(CONTACT_RELATIONSHIPS), contact?.relationship || "other", {
      name: "relationship",
    });
    const linkedin = input("url", {
      name: "linkedin_url",
      value: contact?.linkedin_url ?? "",
      maxlength: 500,
      autocomplete: "off",
      spellcheck: "false",
      placeholder: "https://www.linkedin.com/in/name",
    });
    const tags = input("text", { name: "tags", value: (contact?.tags || []).join(", "), autocomplete: "off" });
    const followUp = input("date", { name: "next_follow_up_at", value: localDate(contact?.next_follow_up_at) });
    const notes = el("textarea", "hunter-input hunter-textarea");
    notes.name = "notes";
    notes.rows = 3;
    notes.maxLength = 4000;
    notes.value = contact?.notes ?? "";

    const errors = new Map();
    const withError = (labelText, control, options = {}) => {
      const wrap = field(labelText, control, options);
      const slot = el("div", "hunter-msg-slot");
      slot.id = `${idBase}-${control.name}-error`;
      const described = control.getAttribute("aria-describedby");
      control.setAttribute("aria-describedby", described ? `${described} ${slot.id}` : slot.id);
      wrap.appendChild(slot);
      errors.set(control, slot);
      return wrap;
    };

    const notesField = withError("Notes", notes, { hint: "At most 4,000 characters. Kept here only." });
    notesField.classList.add("hunter-field--wide");
    form.append(
      withError("Name", name),
      withError("Email", email, { hint: "Optional. Drafts are addressed to it." }),
      withError("Company", company),
      withError("Title", title),
      field("Relationship", relationship),
      withError("LinkedIn profile", linkedin, { hint: "Optional. A link you can open; Hunter never visits it." }),
      withError("Tags", tags, { hint: "Separate with commas. At most 20." }),
      withError("Follow up on", followUp, { hint: "Optional. The contact shows under Follow-ups due from that day." }),
      notesField,
    );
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

    function problem(control, text) {
      control.setAttribute("aria-invalid", "true");
      showMessage(errors.get(control), text, "error");
      control.focus();
      return null;
    }

    function read() {
      for (const [control, slot] of errors) {
        control.removeAttribute("aria-invalid");
        showMessage(slot, "");
      }
      showMessage(formError, "");
      const values = {
        full_name: name.value.trim(),
        email: email.value.trim() || null,
        company_name: company.value.trim() || null,
        title: title.value.trim() || null,
        relationship: relationship.value,
        linkedin_url: linkedin.value.trim() || null,
        notes: notes.value.trim() || null,
        tags: splitList(tags.value),
        next_follow_up_at: dateToIso(followUp.value),
      };
      if (!values.full_name) return problem(name, "Enter the contact's name.");
      if (values.email && !EMAIL.test(values.email))
        return problem(email, "Enter an email address such as name@example.com, or leave it empty.");
      if (values.linkedin_url && !LINKEDIN_URL.test(values.linkedin_url)) {
        return problem(linkedin, "Paste a profile link that starts https://www.linkedin.com/in/, or leave it empty.");
      }
      if (values.tags.length > MAX_TAGS) return problem(tags, `Use at most ${MAX_TAGS} tags.`);
      if (values.tags.some((tag) => tag.length > MAX_TAG))
        return problem(tags, `Keep each tag to ${MAX_TAG} characters.`);
      if (followUp.value && !values.next_follow_up_at) return problem(followUp, "Enter a date, or leave it empty.");
      return values;
    }

    /** Only the fields that changed, for PATCH. */
    function changes(values) {
      const before = {
        full_name: contact.full_name,
        email: contact.email ?? null,
        company_name: contact.company_name ?? null,
        title: contact.title ?? null,
        relationship: contact.relationship,
        linkedin_url: contact.linkedin_url ?? null,
        notes: contact.notes ?? null,
        tags: contact.tags || [],
        next_follow_up_at: localDate(contact.next_follow_up_at),
      };
      const out = {};
      for (const [key, value] of Object.entries(values)) {
        const was = before[key];
        if (key === "next_follow_up_at") {
          if (followUp.value !== was) out[key] = value;
        } else if (JSON.stringify(value) !== JSON.stringify(was)) out[key] = value;
      }
      return out;
    }

    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const values = read();
      if (!values) return;
      busy(save, async () => {
        let result;
        if (contact) {
          const body = changes(values);
          if (!Object.keys(body).length) {
            onDone(null, "Nothing changed.");
            return;
          }
          result = await request(
            `${API_BASE}/hunter/contacts/${encodeURIComponent(contact.id)}`,
            { method: "PATCH", json: body },
            formError,
            form,
          );
        } else {
          const body = { ...values };
          for (const key of Object.keys(body))
            if (body[key] === null || (Array.isArray(body[key]) && !body[key].length)) delete body[key];
          result = await request(`${API_BASE}/hunter/contacts`, { method: "POST", json: body }, formError, form);
        }
        if (!result) return;
        if (!contact) form.reset();
        await onDone(result.data, contact ? `Saved “${values.full_name}”.` : `Added “${values.full_name}”.`);
      });
    });
    return { form, focus: () => name.focus() };
  }

  // --- Interactions and drafts -----------------------------------------------

  async function copyDraft(draft, slot) {
    try {
      await navigator.clipboard.writeText(`Subject: ${draft.subject}\n\n${draft.body}`);
      say("Draft copied.");
      showMessage(slot, "");
    } catch {
      showMessage(slot, "Copying is not available here. Select the text and copy it instead.", "error");
    }
  }

  function openDraft(contact, template, draft, onSent) {
    modal?.close(true);
    modal = createModal({
      id: "hunter-contact-draft",
      title: `Draft: ${label(DRAFT_TEMPLATES, template)}`,
      className: "hunter-dialog--wide",
      onClose: () => {
        modal = null;
      },
    });
    const body = modal.body;
    body.appendChild(
      el(
        "p",
        "hunter-hint",
        contact.email
          ? `To ${contact.full_name} (${contact.email})`
          : `For ${contact.full_name}. Add the recipient in your mail app.`,
      ),
    );
    body.append(
      el("p", "hunter-label", "Subject"),
      el("p", "hunter-draft-subject", draft.subject || ""),
      el("p", "hunter-label", "Message"),
      el("div", "hunter-draft-body", draft.body || ""),
      el("p", "hunter-hint", "Hunter sends nothing. Edit it in your mail app before you send it."),
    );
    const slot = el("div", "hunter-msg-slot");
    const actions = el("div", "hunter-action-row");
    const href = safeMailto(draft.mailto);
    if (href) {
      const link = el("a", "admin-btn admin-btn--primary hunter-mailto", "Open in your mail app");
      link.href = href;
      actions.appendChild(link);
    }
    const copy = button("Copy", { iconName: "copy" });
    copy.addEventListener("click", () => copyDraft(draft, slot));
    const sent = button("Mark as sent", { iconName: "check" });
    sent.addEventListener("click", () =>
      busy(sent, async () => {
        const result = await request(
          `${API_BASE}/hunter/contacts/${encodeURIComponent(contact.id)}/interactions`,
          { method: "POST", json: { kind: "email_sent" } },
          slot,
        );
        if (!result) return;
        modal?.close(true);
        say(`Logged an email to ${contact.full_name}.`);
        await onSent();
      }),
    );
    const close = button("Close");
    close.addEventListener("click", () => modal?.close());
    actions.append(copy, sent, close);
    body.append(actions, slot);
    modal.show();
    (actions.querySelector("a, button") || close).focus();
  }

  function renderLog(items, host) {
    if (!items.length) {
      host.replaceChildren(el("p", "admin-muted", "Nothing logged yet."));
      return;
    }
    const list = el("ol", "hunter-events hunter-contact-log");
    for (const item of items) {
      const row = el("li", "");
      row.append(
        el("span", "hunter-contact-log-when", formatDate(item.occurred_at, { time: false })),
        el("span", "", ` ${label(INTERACTION_KINDS, item.kind)}`),
      );
      if (item.note) row.appendChild(el("span", "hunter-contact-log-note", item.note));
      list.appendChild(row);
    }
    host.replaceChildren(list);
  }

  /** The row's open panel: the log, Log interaction and Draft email. */
  function detailPanel(contact, panel) {
    const idBase = nextId("hunter-contact-detail");
    const logHost = el("div", "hunter-contact-log-host");
    logHost.appendChild(el("p", "hunter-hint", "Loading the log…"));
    const facts = el("div", "hunter-contact-facts");
    const linkedin = safeHref(contact.linkedin_url);
    if (linkedin && LINKEDIN_URL.test(contact.linkedin_url)) {
      const link = el("a", "hunter-link");
      link.href = linkedin;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
      link.append(el("span", "", "LinkedIn profile"), icon("arrow-up-right-from-square"));
      facts.appendChild(link);
    }
    if (contact.tags?.length) facts.appendChild(el("span", "admin-muted", `Tags: ${contact.tags.join(", ")}`));
    if (contact.notes) facts.appendChild(el("p", "hunter-contact-notes", contact.notes));

    const refreshLog = async () => {
      const result = await send(`${API_BASE}/hunter/contacts/${encodeURIComponent(contact.id)}/interactions`);
      if (isDenied(result)) return denied();
      if (!result.ok) {
        showMessage(logHost, "Could not load the log. Close and open the contact again.", "error");
        return;
      }
      renderLog(result.data?.items || [], logHost);
    };

    // Log interaction.
    const logForm = el("form", "hunter-form hunter-form--inline hunter-contact-log-form");
    logForm.noValidate = true;
    const kind = select(
      Object.entries(INTERACTION_KINDS).filter(([value]) => value !== "email_drafted"),
      "note",
      { name: "kind" },
    );
    const when = input("date", { name: "occurred_at", value: "" });
    const note = el("textarea", "hunter-input hunter-textarea");
    note.name = "note";
    note.rows = 2;
    note.maxLength = 2000;
    const logSlot = el("div", "hunter-msg-slot");
    const logSave = button("Log interaction", { variant: "primary", iconName: "plus", type: "submit" });
    logForm.append(
      field("What happened", kind),
      field("When", when, { hint: "Leave empty for today." }),
      field("Note", note, { hint: "Optional. At most 2,000 characters.", className: "hunter-field--wide" }),
      logSave,
      logSlot,
    );
    logForm.addEventListener("submit", (event) => {
      event.preventDefault();
      busy(logSave, async () => {
        showMessage(logSlot, "");
        const json = { kind: kind.value };
        const at = dateToIso(when.value, 12);
        if (at) json.occurred_at = at;
        if (note.value.trim()) json.note = note.value.trim();
        const result = await request(
          `${API_BASE}/hunter/contacts/${encodeURIComponent(contact.id)}/interactions`,
          { method: "POST", json },
          logSlot,
          logForm,
        );
        if (!result) return;
        logForm.reset();
        say(`Logged: ${label(INTERACTION_KINDS, json.kind)}.`);
        await refreshLog();
      });
    });

    // Draft email.
    const draftRow = el("div", "hunter-form hunter-form--inline hunter-contact-draft");
    const template = select(Object.entries(DRAFT_TEMPLATES), "referral_request", { name: "template" });
    template.id = `${idBase}-template`;
    const draftSlot = el("div", "hunter-msg-slot");
    const draft = button("Draft email", { iconName: "envelope", label: `Draft an email to ${contact.full_name}` });
    draft.addEventListener("click", () =>
      busy(draft, async () => {
        showMessage(draftSlot, "");
        const result = await request(
          `${API_BASE}/hunter/contacts/${encodeURIComponent(contact.id)}/draft`,
          { method: "POST", json: { template: template.value } },
          draftSlot,
        );
        if (!result) return;
        openDraft(contact, template.value, result.data || {}, refreshLog);
      }),
    );
    draftRow.append(field("Template", template), draft, draftSlot);

    const logHeading = el("h3", "hunter-subheading", "Interactions");
    panel.replaceChildren(
      facts,
      logHeading,
      logHost,
      logForm,
      el("h3", "hunter-subheading", "Draft an email"),
      draftRow,
    );
    refreshLog();
  }

  // --- The list ----------------------------------------------------------------

  function contactRow(contact) {
    const row = el("li", "hunter-list-item hunter-contact");
    row.dataset.contactId = contact.id;
    const text = el("div", "hunter-list-text");
    const titleRow = el("span", "hunter-list-title", contact.full_name);
    titleRow.appendChild(badge(label(CONTACT_RELATIONSHIPS, contact.relationship), "muted"));
    if (contact.archived_at) titleRow.appendChild(badge("Archived", "muted"));
    text.appendChild(titleRow);
    const role = roleLine(contact);
    if (role) text.appendChild(el("span", "hunter-hint", role));
    const dates = [];
    if (contact.last_contacted_at)
      dates.push(`Last contacted ${formatDate(contact.last_contacted_at, { time: false })}`);
    if (contact.next_follow_up_at) dates.push(`Follow up ${formatDate(contact.next_follow_up_at, { time: false })}`);
    if (dates.length) {
      const line = el("span", "hunter-hint", dates.join(" · "));
      if (isDue(contact)) line.prepend(badge("Due", "warn"), " ");
      text.appendChild(line);
    }

    const panel = el("div", "hunter-contact-panel");
    panel.id = nextId("hunter-contact-panel");
    panel.hidden = true;
    const slot = el("div", "hunter-msg-slot");
    const actions = el("div", "hunter-action-row");
    const open = button("Open", { iconName: "chevron-down", label: `Open ${contact.full_name}` });
    open.setAttribute("aria-expanded", "false");
    open.setAttribute("aria-controls", panel.id);
    const setOpen = (on) => {
      panel.hidden = !on;
      open.setAttribute("aria-expanded", String(on));
      open.querySelector("span").textContent = on ? "Close" : "Open";
      open.setAttribute("aria-label", `${on ? "Close" : "Open"} ${contact.full_name}`);
      openId = on ? contact.id : openId === contact.id ? null : openId;
      if (on) detailPanel(contact, panel);
      else panel.replaceChildren();
    };
    open.addEventListener("click", () => setOpen(panel.hidden));

    const edit = button("Edit", { iconName: "pen", label: `Edit ${contact.full_name}` });
    const archive = button(contact.archived_at ? "Restore" : "Archive", {
      iconName: contact.archived_at ? "rotate-left" : "eye-slash",
      label: `${contact.archived_at ? "Restore" : "Archive"} ${contact.full_name}`,
    });
    archive.addEventListener("click", () =>
      busy(archive, async () => {
        showMessage(slot, "");
        const result = await request(
          `${API_BASE}/hunter/contacts/${encodeURIComponent(contact.id)}`,
          { method: "PATCH", json: { archived: !contact.archived_at } },
          slot,
        );
        if (!result) return;
        say(contact.archived_at ? `Restored “${contact.full_name}”.` : `Archived “${contact.full_name}”.`);
        await load();
      }),
    );
    const del = button("Delete", { variant: "danger", iconName: "trash-can", label: `Delete ${contact.full_name}` });
    del.addEventListener("click", async () => {
      showMessage(slot, "");
      const confirmed = await confirmFirst({
        title: `Delete “${contact.full_name}”?`,
        body: "The contact and their interaction log go. Archive them instead to keep the history.",
        confirmLabel: "Delete contact",
      });
      if (!confirmed) return;
      await busy(del, async () => {
        const result = await request(
          `${API_BASE}/hunter/contacts/${encodeURIComponent(contact.id)}`,
          { method: "DELETE" },
          slot,
        );
        if (!result) return;
        say(`Deleted “${contact.full_name}”.`);
        await load();
      });
    });
    actions.append(open, edit, archive, del);
    row.append(text, actions, slot, panel);
    const view = [...row.childNodes];
    edit.addEventListener("click", () => {
      const restore = () => {
        row.replaceChildren(...view);
        edit.focus();
      };
      const built = contactForm({
        contact,
        submitText: "Save",
        onCancel: restore,
        onDone: async (_saved, text) => {
          say(text);
          if (_saved) await load({ focusId: contact.id });
          else restore();
        },
      });
      row.replaceChildren(built.form);
      built.focus();
    });
    if (openId === contact.id) setOpen(true);
    return row;
  }

  function filterBar() {
    const form = el("form", "hunter-form hunter-form--inline hunter-network-filters");
    form.setAttribute("role", "search");
    form.setAttribute("aria-label", "Filter contacts");
    form.noValidate = true;
    const q = input("search", { name: "q", value: state.q, maxlength: 100, autocomplete: "off" });
    const options = [["", "Every company"], ...[...companies.entries()].sort((a, b) => a[1].localeCompare(b[1]))];
    if (state.companyKey && !companies.has(state.companyKey))
      options.push([state.companyKey, state.companyName || state.companyKey]);
    const company = select(options, state.companyKey, { name: "company_key" });
    const go = button("Search", { iconName: "magnifying-glass", type: "submit" });
    const due = el("button", `hunter-chip${state.due ? " is-active" : ""}`);
    due.type = "button";
    due.setAttribute("aria-pressed", String(state.due));
    due.append(icon("filter"), el("span", "", "Follow-ups due"));
    const archivedBox = el("input");
    archivedBox.type = "checkbox";
    archivedBox.id = nextId("hunter-network-archived");
    archivedBox.checked = state.archived;
    const archivedLabel = el("label", "hunter-check-label", "Show archived");
    archivedLabel.htmlFor = archivedBox.id;
    const archivedRow = el("span", "hunter-check");
    archivedRow.append(archivedBox, archivedLabel);

    form.append(
      field("Search contacts", q, { hint: "A name, company, title or tag." }),
      field("Company", company),
      go,
      due,
      archivedRow,
    );
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      state = { ...state, q: q.value.trim() };
      load({ focus: "q" });
    });
    company.addEventListener("change", () => {
      state = { ...state, companyKey: company.value, companyName: companies.get(company.value) || "" };
      load({ focus: "company" });
    });
    due.addEventListener("click", () => {
      state = { ...state, due: !state.due };
      load({ focus: "due" });
    });
    archivedBox.addEventListener("change", () => {
      state = { ...state, archived: archivedBox.checked };
      load({ focus: "archived" });
    });
    return { node: form, controls: { q, company, due, archived: archivedBox } };
  }

  function importDetails() {
    const details = el("details", "hunter-details hunter-network-import");
    details.appendChild(el("summary", "", "Import contacts (CSV)"));
    const form = el("form", "hunter-form");
    form.noValidate = true;
    const file = input("file", { name: "file", accept: ".csv,text/csv" });
    const errors = el("div", "hunter-msg-slot");
    const result = el("div", "hunter-import-result");
    result.setAttribute("aria-live", "polite");
    const go = button("Import", { variant: "primary", iconName: "plus", type: "submit" });
    form.append(field("CSV file", file, { hint: IMPORT_HINT }), errors, go);
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const chosen = file.files && file.files[0];
      file.removeAttribute("aria-invalid");
      showMessage(errors, "");
      if (!chosen) {
        file.setAttribute("aria-invalid", "true");
        showMessage(errors, "Choose a CSV file first.", "error");
        file.focus();
        return;
      }
      busy(go, async () => {
        const data = new FormData();
        data.append("file", chosen, chosen.name);
        const answer = await request(
          `${API_BASE}/hunter/contacts/import`,
          { method: "POST", body: data },
          errors,
          form,
        );
        if (!answer) return;
        form.reset();
        const counts = answer.data || {};
        const summary = `Imported: ${counts.created || 0} added, ${counts.updated || 0} updated, ${counts.skipped || 0} skipped.`;
        const nodes = [el("p", "hunter-msg hunter-msg--ok", summary)];
        if (counts.errors?.length) {
          const list = el("ul", "hunter-import-errors");
          for (const problem of counts.errors)
            list.appendChild(el("li", "", `Row ${problem.row}: ${label(CONTACT_IMPORT_ERRORS, problem.code)}`));
          nodes.push(el("p", "hunter-label", "Rows not imported"), list);
        }
        say(summary);
        await load({ keepImport: nodes });
      });
    });
    details.append(form, result);
    return { details, result };
  }

  function render(items, { focus = null, focusId = null, keepImport = null } = {}) {
    const note = el("p", "hunter-searches-note");
    note.setAttribute("role", "note");
    note.append(icon("circle-info"), el("span", "hunter-note-text", NOTE));
    dismissibleNote(note, "network");

    const { node, body } = card({ title: "Network", iconName: "share-nodes", meta: String(items.length) });
    node.id = "hunter-network";
    const heading = node.querySelector(".admin-card-title");
    heading.tabIndex = -1;
    const bar = filterBar();
    // R23: no contacts and no filter - nothing to filter, so no filter row.
    const filtering = Boolean(state.q || state.companyKey || state.due || state.archived);
    if (items.length || filtering) body.appendChild(bar.node);
    const add = el("details", "hunter-details hunter-network-add");
    add.appendChild(el("summary", "", "Add a contact"));
    if (state.companyKey) {
      const row = el("p", "hunter-network-filtered");
      row.appendChild(
        el(
          "span",
          "",
          `Showing contacts at ${state.companyName || companies.get(state.companyKey) || state.companyKey}.`,
        ),
      );
      const clearFilter = button("Clear filter", { iconName: "times" });
      clearFilter.addEventListener("click", () => {
        state = { ...state, companyKey: "", companyName: "" };
        load({ focus: "company" });
      });
      row.appendChild(clearFilter);
      body.appendChild(row);
    }
    if (!items.length) {
      const filtered = state.q || state.companyKey || state.due;
      body.appendChild(
        filtered
          ? emptyState("No contacts match. Clear the filters to see everyone.", "user-plus")
          : emptyWithAdd("No contacts yet. Add one, or import a CSV.", "user-plus", "Add a contact", add),
      );
    } else {
      const list = el("ul", "hunter-list hunter-contacts");
      for (const contact of items) list.appendChild(contactRow(contact));
      body.appendChild(list);
    }

    const created = contactForm({
      submitText: "Add contact",
      onDone: async (_saved, text) => {
        say(text);
        await load({ focus: "add" });
      },
    });
    add.appendChild(created.form);
    const imported = importDetails();
    if (keepImport) {
      imported.details.open = true;
      imported.result.replaceChildren(...keepImport);
    }
    root.replaceChildren(note, node, add, imported.details);

    if (focus === "heading") heading.focus();
    else if (focus === "add") add.querySelector("summary").focus();
    else if (focus && bar.controls[focus]) bar.controls[focus].focus();
    if (focusId) {
      const row = [...root.querySelectorAll(".hunter-contact")].find(
        (node) => node.dataset.contactId === String(focusId),
      );
      row?.querySelector("button")?.focus();
    }
  }

  async function load(options = {}) {
    const mine = ++seq;
    loadedOnce = true;
    if (!root.childNodes.length) root.replaceChildren(skeleton(3));
    const params = new URLSearchParams();
    if (state.q) params.set("q", state.q);
    if (state.companyKey) params.set("company_key", state.companyKey);
    if (state.due) params.set("due", "true");
    if (state.archived) params.set("archived", "true");
    // Always "?...", even empty: the API-contract test reads the path up to "?".
    const result = await send(`${API_BASE}/hunter/contacts?${params.toString()}`);
    if (mine !== seq) return false;
    if (isDenied(result)) {
      denied();
      return false;
    }
    if (!result.ok) {
      root.replaceChildren(failureCard("Network", "share-nodes", () => load()));
      return false;
    }
    const items = result.data?.items || [];
    for (const contact of items) {
      if (contact.company_key && contact.company_name && !companies.has(contact.company_key))
        companies.set(contact.company_key, contact.company_name);
    }
    render(items, options);
    return true;
  }

  /** Show only `company_key`'s contacts. Loads now if the tab has loaded;
   *  otherwise the tab's first load uses it. */
  function filter({ company_key: key = "", company = "" } = {}) {
    state = { q: "", companyKey: key || "", companyName: company || "", due: false, archived: false };
    openId = null;
    if (loadedOnce) return load({ focus: "heading" });
    return Promise.resolve(true);
  }

  function clear() {
    seq += 1;
    loadedOnce = false;
    state = { q: "", companyKey: "", companyName: "", due: false, archived: false };
    openId = null;
    companies.clear();
    modal?.close(true);
    modal = null;
    root.replaceChildren();
  }

  return { load, clear, filter };
}
