/**
 * The Profile tab (`GET`/`PUT /hunter/profile`): who you are on an
 * application, how Hunter may act (the mode picker), how far it may rewrite,
 * how fast it may go, and which regions' questions apply (R38).
 *
 * Organized into sections: "About you", "How Hunter works", and "Pace & budget".
 * Features timezone dropdown (Intl.supportedValuesOf), country dropdown, plain-language
 * pause reasons, and an unsaved changes guard on refresh.
 */

import { API_BASE } from "../analytics.js";
import { el, badge, card, failureCard, skeleton } from "../admin-ui.js";
import { button, field, humanize, input, isDenied, select, send, showMessage, splitList } from "./hunter-api.js";

export const MODES = [
  ["copilot", "Copilot", "Hunter prepares; you review and submit everything yourself."],
  ["review_each", "Review each", "Every application waits for your approval."],
  ["review_documents", "Review documents", "Approve the resume and answers once per application."],
  ["auto_strong", "Auto (strong fits)", "Submits strong matches without asking."],
  ["auto_all", "Auto (everything)", "Submits every match without asking."],
  ["paused", "Paused", "Hunter does nothing until you resume."],
];
export const PHASE_2_MODES = new Set(["auto_strong", "auto_all"]);

const LEVELS = [
  [0, "L0 - send the master resume unchanged"],
  [1, "L1 - reorder and select bullets"],
  [2, "L2 - reword to the posting"],
  [3, "L3 - reword and infer (each inference needs your tick)"],
];
const COVER = [
  ["off", "Never"],
  ["when_required", "Only when the form requires one"],
  ["always", "Always"],
];

const COMMON_COUNTRIES = [
  ["", "Select country"],
  ["US", "United States (US)"],
  ["CA", "Canada (CA)"],
  ["GB", "United Kingdom (GB)"],
  ["DE", "Germany (DE)"],
  ["FR", "France (FR)"],
  ["AU", "Australia (AU)"],
  ["IN", "India (IN)"],
  ["NL", "Netherlands (NL)"],
  ["IE", "Ireland (IE)"],
  ["SG", "Singapore (SG)"],
];

const TEXT_FIELDS = [
  ["legal_first_name", "Legal first name", "text"],
  ["legal_last_name", "Legal last name", "text"],
  ["preferred_name", "Preferred name", "text"],
  ["contact_email", "Contact email", "email"],
  ["phone_e164", "Phone (+15551234567)", "tel"],
  ["city", "City", "text"],
  ["current_title", "Current title", "text"],
];

function toClock(minutes) {
  const value = Math.max(0, Math.min(1439, Number(minutes) || 0));
  return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
}

function fromClock(text, fallback) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(text || "");
  return match ? Number(match[1]) * 60 + Number(match[2]) : fallback;
}

/** The mode radios. Returns the fieldset; the checked radio is the value. */
export function modePicker(current, available) {
  const allowed = new Set(available || []);
  const fieldset = el("fieldset", "hunter-modes hunter-fieldset");
  fieldset.appendChild(el("legend", "hunter-subtitle", "Mode"));
  for (const [value, label, description] of MODES) {
    const row = el("div", "hunter-mode");
    const radio = el("input");
    radio.type = "radio";
    radio.name = "apply_mode";
    radio.value = value;
    radio.id = `hunter-mode-${value}`;
    radio.checked = value === current;
    radio.disabled = PHASE_2_MODES.has(value) || !allowed.has(value);
    const text = el("label", "hunter-mode-label");
    text.htmlFor = radio.id;
    const name = el("span", "hunter-mode-name", label);
    if (PHASE_2_MODES.has(value)) name.appendChild(badge("Phase 2", "muted"));
    else if (!allowed.has(value)) name.appendChild(badge("Unavailable", "muted"));
    text.append(name, el("span", "hunter-hint", description));
    row.append(radio, text);
    fieldset.appendChild(row);
  }
  return fieldset;
}

/** `ctx`: { announce, onDenied, onProfile(profile) } */
export function createProfile(root, ctx) {
  let seq = 0;
  let isDirty = false;

  function onBeforeUnload(event) {
    if (isDirty) {
      event.preventDefault();
      event.returnValue = "";
    }
  }

  window.addEventListener("beforeunload", onBeforeUnload);

  function render(profile) {
    const { node, body } = card({ title: "Profile", iconName: "sliders" });
    const form = el("form", "hunter-form");
    form.noValidate = true;
    const status = el("div", "hunter-msg-slot");

    const markDirty = () => {
      isDirty = true;
    };
    form.addEventListener("input", markDirty);
    form.addEventListener("change", markDirty);

    // --- Section 1: About you ------------------------------------------------
    const identity = el("fieldset", "hunter-grid hunter-fieldset");
    identity.appendChild(el("legend", "hunter-subtitle", "About you"));
    const inputs = {};
    for (const [key, label, type] of TEXT_FIELDS) {
      inputs[key] = input(type, { name: key, value: profile[key] ?? "", autocomplete: "off" });
      identity.appendChild(field(label, inputs[key]));
    }
    const countryVal = (profile.country || "").toUpperCase();
    const hasCountryOption = COMMON_COUNTRIES.some(([code]) => code === countryVal);
    const countryOptions = hasCountryOption
      ? COMMON_COUNTRIES
      : [...COMMON_COUNTRIES, [countryVal, `${countryVal} (Custom)`]];
    const countrySelect = select(countryOptions, countryVal, { name: "country" });
    identity.appendChild(field("Country", countrySelect));

    const regions = input("text", {
      name: "regions",
      value: (profile.regions || []).join(", "),
      autocomplete: "off",
      placeholder: "US, GB, DE",
    });
    identity.appendChild(
      field("Regions", regions, {
        hint: "Where you apply, as 2-letter country codes: US, GB, DE. Drives the catalog's questions.",
      })
    );

    // --- Section 2: How Hunter works -----------------------------------------
    const howHunterWorks = el("section", "hunter-profile-section");
    howHunterWorks.appendChild(el("h3", "hunter-subtitle", "How Hunter works"));
    howHunterWorks.appendChild(modePicker(profile.apply_mode, profile.available_modes));

    const level = select(LEVELS, profile.default_rewrite_level, { name: "default_rewrite_level" });
    const cover = select(COVER, profile.cover_letter_mode, { name: "cover_letter_mode" });
    const settings = el("div", "hunter-grid");
    settings.append(
      field("Rewrite level", level, { hint: "How far Hunter may change your resume for a posting." }),
      field("Cover letters", cover)
    );
    howHunterWorks.appendChild(settings);

    // --- Section 3: Pace & budget --------------------------------------------
    const pace = el("fieldset", "hunter-grid hunter-fieldset");
    pace.appendChild(el("legend", "hunter-subtitle", "Pace & budget"));
    pace.appendChild(el("p", "hunter-hint", "Used when auto-apply arrives in Phase 2."));

    const perDay = input("number", { name: "pace_max_per_day", value: profile.pace_max_per_day, min: 1, max: 25 });
    const interval = input("number", { name: "pace_min_interval_minutes", value: profile.pace_min_interval_minutes, min: 15, max: 1440 });
    const start = input("time", { name: "pace_active_start_min", value: toClock(profile.pace_active_start_min) });
    const end = input("time", { name: "pace_active_end_min", value: toClock(Math.min(profile.pace_active_end_min, 1439)) });

    // Timezone selector
    const supportedZones =
      typeof Intl !== "undefined" && typeof Intl.supportedValuesOf === "function"
        ? Intl.supportedValuesOf("timeZone")
        : ["UTC", "America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "Europe/London"];
    const currentZone = profile.pace_timezone || "UTC";
    const zoneOptions = supportedZones.includes(currentZone)
      ? supportedZones.map((z) => [z, z])
      : [[currentZone, currentZone], ...supportedZones.map((z) => [z, z])];
    const zoneSelect = select(zoneOptions, currentZone, { name: "pace_timezone" });

    const budget = input("number", {
      name: "ai_daily_budget_usd",
      value: Number(profile.ai_daily_budget_usd),
      min: 0,
      max: Number(profile.ai_daily_budget_ceiling_usd) || 100,
      step: "0.01",
    });
    const ghost = input("number", { name: "ghost_after_days", value: profile.ghost_after_days, min: 7, max: 180 });
    pace.append(
      field("Applications per day", perDay),
      field("Minutes between applications", interval),
      field("Active from", start),
      field("Active until", end),
      field("Time zone", zoneSelect, { hint: "Standard IANA time zone." }),
      field("Daily AI budget (USD)", budget, { hint: `Ceiling ${profile.ai_daily_budget_ceiling_usd}.` }),
      field("Ghosted after (days)", ghost)
    );

    form.append(
      identity,
      howHunterWorks,
      pace,
      button("Save profile", { variant: "primary", iconName: "check", type: "submit" }),
      status
    );

    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      const mode = form.querySelector('input[name="apply_mode"]:checked');
      const bodyPayload = {
        default_rewrite_level: Number(level.value),
        cover_letter_mode: cover.value,
        pace_max_per_day: Number(perDay.value),
        pace_min_interval_minutes: Number(interval.value),
        pace_active_start_min: fromClock(start.value, profile.pace_active_start_min),
        pace_active_end_min: end.value === "23:59" ? 1440 : fromClock(end.value, profile.pace_active_end_min),
        pace_timezone: zoneSelect.value.trim(),
        ai_daily_budget_usd: Number(budget.value || 0).toFixed(2),
        ghost_after_days: Number(ghost.value),
        regions: splitList(regions.value.replace(/\s+/g, ",")).map((code) => code.toUpperCase()),
      };
      if (countrySelect.value) bodyPayload.country = countrySelect.value;
      if (mode) bodyPayload.apply_mode = mode.value;
      for (const [key] of TEXT_FIELDS) {
        const val = inputs[key].value.trim();
        if (val || profile[key]) bodyPayload[key] = val || null;
      }
      if (bodyPayload.contact_email === null) delete bodyPayload.contact_email;
      const result = await send(`${API_BASE}/hunter/profile`, { method: "PUT", json: bodyPayload });
      if (isDenied(result)) {
        ctx.onDenied?.();
        return;
      }
      if (!result.ok) {
        showMessage(status, result.message, "error");
        return;
      }
      isDirty = false;
      showMessage(status, "Profile saved.", "ok");
      ctx.announce?.("Profile saved.", "ok");
      ctx.onProfile?.(result.data);
    });

    body.appendChild(form);
    if (profile.paused_at) {
      const why = profile.paused_reason ? humanize(profile.paused_reason) : "Paused by you";
      body.prepend(el("p", "hunter-msg hunter-msg--warn", `Hunter is currently paused (${why}).`));
    }
    root.replaceChildren(node);
  }

  async function load() {
    const mine = ++seq;
    if (!root.childNodes.length) root.replaceChildren(skeleton(6));
    const result = await send(`${API_BASE}/hunter/profile`);
    if (mine !== seq) return false;
    if (isDenied(result)) {
      clear();
      ctx.onDenied?.();
      return false;
    }
    if (!result.ok) {
      root.replaceChildren(failureCard("Profile", "sliders", () => load()));
      return false;
    }
    ctx.onProfile?.(result.data);
    render(result.data);
    return true;
  }

  function clear() {
    seq += 1;
    isDirty = false;
    window.removeEventListener("beforeunload", onBeforeUnload);
    root.replaceChildren();
  }

  return { load, clear };
}
