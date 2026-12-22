/**
 * The Profile tab (`GET`/`PUT /hunter/profile`, R38): one form in three
 * fieldsets.
 *
 * - About you: identity, contact, address (a country select), links, the
 *   regions you apply in (a searchable multi-select of the question
 *   catalog's codes, at most 20) and the skills inventory (rows of name,
 *   years and level, at most 200).
 * - How Hunter works: the automation section (hunter-automation.js, fed by
 *   `GET /hunter/automation/status`), the mode picker, the rewrite level, the
 *   auto fit score, cover letters. The auto modes are selectable only when
 *   the server's worker is enabled; otherwise they sit disabled under
 *   "Coming later (Phase 2)". Choosing one opens the terms dialog, then saves
 *   with `automation_terms_ack` and, when the server asks, a step-up.
 * - Pace & budget: the AI budget, the no-reply and follow-up windows, the
 *   pace and per-company limits, and a preview of the next slot.
 *
 * Every field checks its own constraints as you type (R15, `field()` in
 * hunter-api.js), and Save waits until they all pass.
 *
 * After the form, as its own card and outside the form's payload and its
 * unsaved-edits guard, sits the "AI model" section (hunter-ai-keys.js).
 *
 * A pause reads in words (`PAUSE_REASONS`), with Resume unless the account
 * lifecycle set it. Unsaved
 * edits hold Refresh behind a confirm (`ctx.setBeforeRefresh`) and arm a
 * `beforeunload` guard for as long as they last.
 */

import { API_BASE } from "../analytics.js";
import { el, badge, card, failureCard, skeleton } from "../admin-ui.js";
import {
  announce,
  busy,
  button,
  confirmFirst,
  field,
  input,
  checkControl,
  isDenied,
  multiSelect,
  select,
  send,
  showMessage,
  validateForm,
} from "./hunter-api.js";
import { APPLY_MODES, REWRITE_LEVELS, applyModeLabel, rewriteLevelLabel } from "./hunter-labels.js";
import { automationPanel, isAutoMode, pacePreview, termsDialog } from "./hunter-automation.js";
import { dismissStepUp, withStepUp } from "./hunter-stepup.js";
import { createAIKeys } from "./hunter-ai-keys.js";

/** `APPLY_MODES` in display order, Phase 1 first. */
export const MODES = Object.keys(APPLY_MODES);
export const PHASE_2_MODES = new Set(MODES.filter((mode) => APPLY_MODES[mode].phase === 2));

/* Every Phase 2 mode submits on its own, so each needs the terms and the
   step-up - `autonomous` (R13) included. Moving to `autonomous` from another
   auto mode asks again: it is the one that sends unconfirmed claims. */
const isAuto = (mode) => isAutoMode(mode) || PHASE_2_MODES.has(mode);
const needsTerms = (next, saved) =>
  isAuto(next) && (!isAuto(saved) || (next === "autonomous" && saved !== "autonomous"));

/* `SkillItem` (server/schemas/hunter.py): name 1-80, years 0-60, a level. */
export const MAX_SKILLS = 200;
export const MAX_REGIONS = 20;
const SKILL_LEVELS = [
  ["", "—"],
  ["familiar", "Familiar"],
  ["proficient", "Proficient"],
  ["expert", "Expert"],
];

const COVER = [
  ["off", "Never"],
  ["when_required", "Only when the form requires one"],
  ["always", "Always"],
];

/* ISO 3166-1 alpha-2, the format `ProfileFields.country` accepts. */
const COUNTRY_CODES = (
  "AD AE AF AG AI AL AM AO AQ AR AS AT AU AW AX AZ BA BB BD BE BF BG BH BI BJ BL BM BN BO BQ BR BS BT BV " +
  "BW BY BZ CA CC CD CF CG CH CI CK CL CM CN CO CR CU CV CW CX CY CZ DE DJ DK DM DO DZ EC EE EG EH ER ES " +
  "ET FI FJ FK FM FO FR GA GB GD GE GF GG GH GI GL GM GN GP GQ GR GS GT GU GW GY HK HM HN HR HT HU ID IE " +
  "IL IM IN IO IQ IR IS IT JE JM JO JP KE KG KH KI KM KN KP KR KW KY KZ LA LB LC LI LK LR LS LT LU LV LY " +
  "MA MC MD ME MF MG MH MK ML MM MN MO MP MQ MR MS MT MU MV MW MX MY MZ NA NC NE NF NG NI NL NO NP NR NU " +
  "NZ OM PA PE PF PG PH PK PL PM PN PR PS PT PW PY QA RE RO RS RU RW SA SB SC SD SE SG SH SI SJ SK SL SM " +
  "SN SO SR SS ST SV SX SY SZ TC TD TF TG TH TJ TK TL TM TN TO TR TT TV TW TZ UA UG UM US UY UZ VA VC VE " +
  "VG VI VN VU WF WS YE YT ZA ZM ZW"
).split(" ");

/* The region codes `question_catalog.json` tags questions with, less
   `GLOBAL` (which applies everywhere, so there is nothing to choose). The
   grouping codes come first; the countries follow by name. */
const REGION_GROUPS = {
  REMOTE: "Remote roles",
  EU: "European Union",
  EEA: "European Economic Area",
  LATAM: "Latin America",
};
export const REGION_CODES = [
  ...Object.keys(REGION_GROUPS),
  ..."AE AT AU BE BH BR CA CH CN DE DK ES FI FR GB HK IE IL IN IT JP KR KW LU NL NZ OM PH PL PT QA SA SE SG TR TW US ZA".split(
    " ",
  ),
];

/* Bit i of `pace_active_days` is weekday i, Monday = 1 ... Sunday = 64. */
const DAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];

const ABOUT_FIELDS = [
  ["legal_first_name", "Legal first name", "text", "given-name"],
  ["legal_middle_name", "Legal middle name", "text", "additional-name"],
  ["legal_last_name", "Legal last name", "text", "family-name"],
  ["preferred_name", "Preferred name", "text", "nickname"],
  ["contact_email", "Contact email", "email", "email"],
  ["phone_e164", "Phone", "tel", "tel"],
  ["city", "City", "text", "address-level2"],
  ["region", "State or province", "text", "address-level1"],
  ["postal_code", "Postal code", "text", "postal-code"],
  ["current_employer", "Current employer", "text", "organization"],
  ["current_title", "Current title", "text", "organization-title"],
];
const HINTS = {
  phone_e164: 'e.g. "+1 617 555 0100".',
};

const regionNames = (() => {
  try {
    return new Intl.DisplayNames(undefined, { type: "region" });
  } catch {
    return null;
  }
})();

/** "US" -> "United States", else the code itself. */
function placeName(code) {
  if (REGION_GROUPS[code]) return REGION_GROUPS[code];
  try {
    return regionNames?.of(code) || code;
  } catch {
    return code;
  }
}

function byName(codes) {
  return codes.map((code) => [code, placeName(code)]).sort((a, b) => a[1].localeCompare(b[1]));
}

function toClock(minutes) {
  const value = Math.max(0, Math.min(1439, Number(minutes) || 0));
  return `${String(Math.floor(value / 60)).padStart(2, "0")}:${String(value % 60).padStart(2, "0")}`;
}

function fromClock(text, fallback) {
  const match = /^(\d{1,2}):(\d{2})$/.exec(text || "");
  return match ? Number(match[1]) * 60 + Number(match[2]) : fallback;
}

/** "GitHub https://github.com/you" per line: the last word is the address. */
function linksText(links) {
  return (links || []).map((link) => `${link.label} ${link.url}`).join("\n");
}

function parseLinks(text) {
  const links = [];
  for (const line of String(text || "").split("\n")) {
    const match = /^(.*?)\s*(\S+)$/.exec(line.trim());
    if (!match) continue;
    let name = match[1].trim();
    if (!name) {
      try {
        name = new URL(match[2]).hostname.replace(/^www\./, "");
      } catch {
        name = "Link";
      }
    }
    links.push({ label: name.slice(0, 40), url: match[2] });
  }
  return links;
}

/** A labelled checkbox, the whole row its 44px target. */
function checkbox(name, value, text, checked) {
  const row = el("label", "hunter-check");
  const box = el("input");
  box.type = "checkbox";
  box.name = name;
  box.value = String(value);
  box.checked = Boolean(checked);
  row.append(box, el("span", "hunter-check-label", text));
  return row;
}

function fieldset(title, className = "") {
  const node = el("fieldset", `hunter-fieldset${className ? ` ${className}` : ""}`);
  node.appendChild(el("legend", "hunter-subtitle", title));
  return node;
}

function modeRow(value, current, allowed, autoOn) {
  const row = el("div", "hunter-mode");
  const radio = el("input");
  radio.type = "radio";
  radio.name = "apply_mode";
  radio.value = value;
  radio.id = `hunter-mode-${value}`;
  radio.checked = value === current;
  const later = PHASE_2_MODES.has(value) && !autoOn;
  radio.disabled = later || (!allowed.has(value) && !(autoOn && PHASE_2_MODES.has(value)));
  const text = el("label", "hunter-mode-label");
  text.htmlFor = radio.id;
  const name = el("span", "hunter-mode-name", APPLY_MODES[value].label);
  if (later) name.appendChild(badge("Phase 2", "muted"));
  else if (!allowed.has(value)) name.appendChild(badge("Unavailable", "muted"));
  text.append(name, el("span", "hunter-hint", APPLY_MODES[value].description));
  row.append(radio, text);
  return row;
}

/** The mode radios. With `autoOn` (the worker is enabled) all six sit in one
 *  group; otherwise the auto modes are disabled under "Coming later
 *  (Phase 2)". The checked radio is the value. */
export function modePicker(current, available, autoOn = false) {
  const allowed = new Set(available || []);
  const group = fieldset("Mode", "hunter-modes");
  if (autoOn) {
    for (const value of MODES) group.appendChild(modeRow(value, current, allowed, true));
    return group;
  }
  const later = el("div", "hunter-modes-later");
  const heading = el("p", "hunter-modes-later-title", "Coming later (Phase 2)");
  heading.id = "hunter-modes-later-title";
  later.setAttribute("role", "group");
  later.setAttribute("aria-labelledby", heading.id);
  later.appendChild(heading);
  for (const value of MODES) {
    (PHASE_2_MODES.has(value) ? later : group).appendChild(modeRow(value, current, allowed, false));
  }
  group.appendChild(later);
  return group;
}

/** `ctx`: { onDenied, onProfile(profile), invalidate(tabId), setBeforeRefresh(fn) } */
export function createProfile(root, ctx = {}) {
  let seq = 0;
  let dirty = false;
  /* The AI model section keeps its own host across renders and reloads
     only with the tab, so a save that keeps the mode leaves its form alone. */
  const aiHost = el("div", "hunter-ai-keys-host");
  const aiKeys = createAIKeys(aiHost, {
    get user() {
      return ctx.user;
    },
    onDenied: () => {
      clear();
      ctx.onDenied?.();
    },
  });

  function onBeforeUnload(event) {
    event.preventDefault();
    event.returnValue = "";
  }

  /* The unload guard lives exactly as long as the unsaved edits. */
  function setDirty(next) {
    if (next === dirty) return;
    dirty = next;
    if (dirty) window.addEventListener("beforeunload", onBeforeUnload);
    else window.removeEventListener("beforeunload", onBeforeUnload);
  }

  async function beforeRefresh(activeTab) {
    if (activeTab !== "profile" || !dirty) return true;
    const discard = await confirmFirst({
      title: "Discard changes?",
      body: "Discard your unsaved changes?",
      confirmLabel: "Discard changes",
      cancelLabel: "Keep editing",
      destructive: true,
    });
    if (discard) setDirty(false);
    return discard;
  }

  function render(profile, automation, discovery = null) {
    const { node, body } = card({ title: "Profile", iconName: "sliders" });
    const form = el("form", "hunter-form hunter-profile-form");
    form.noValidate = true;
    form.dataset.validates = "self";
    const status = el("div", "hunter-msg-slot");
    const controls = {};
    const number = (name, value, min, max, step = null) =>
      (controls[name] = input("number", { name, value, min, max, step, inputmode: step ? "decimal" : "numeric" }));

    /* Save waits for every field to pass its own constraints (R15): the
       first bad one takes focus and says why. */
    function blocked() {
      if (!validateForm(form)) return false;
      showMessage(status, "Fix the highlighted fields before saving.", "error");
      return true;
    }

    // --- Skills inventory (R11) ------------------------------------------------
    const skillRows = [];
    const skillList = el("div", "hunter-skill-list");
    const addSkill = button("Add skill", { iconName: "plus" });
    const skillsCap = el("p", "hunter-hint");
    skillsCap.id = "hunter-skills-cap";
    addSkill.setAttribute("aria-describedby", skillsCap.id);

    function syncSkills() {
      const full = skillRows.length >= MAX_SKILLS;
      addSkill.disabled = full;
      skillsCap.textContent = full
        ? `You have listed the most skills Hunter keeps (${MAX_SKILLS}). Remove one to add another.`
        : `Up to ${MAX_SKILLS} skills. Rows with no name are not saved.`;
    }

    /* One row: a name (needed once the row holds a year or a level - a
       wholly blank row is dropped, not refused), years and a level. */
    function skillRow(item = {}) {
      const row = el("div", "hunter-skill-row");
      const name = input("text", { name: "skill_name", value: item.name ?? "", maxlength: 80, autocomplete: "off" });
      const years = input("number", {
        name: "skill_years",
        value: item.years ?? "",
        min: 0,
        max: 60,
        step: 0.5,
        inputmode: "decimal",
      });
      const level = select(SKILL_LEVELS, item.level ?? "", { name: "skill_level" });
      const remove = button("Remove", { iconName: "trash-can" });
      remove.classList.add("hunter-skill-remove");
      const entry = { row, name, years, level };
      const sync = () => {
        name.required = Boolean(name.value.trim() || years.value.trim() || level.value);
        if (name.getAttribute("aria-invalid") === "true") checkControl(name);
        remove.setAttribute("aria-label", `Remove ${name.value.trim() || "this skill"}`);
      };
      name.addEventListener("input", sync);
      years.addEventListener("input", sync);
      level.addEventListener("change", sync);
      remove.addEventListener("click", () => {
        const at = skillRows.indexOf(entry);
        skillRows.splice(at, 1);
        row.remove();
        syncSkills();
        setDirty(true);
        (skillRows[at] || skillRows[at - 1])?.name.focus();
        if (!skillRows.length) addSkill.focus();
      });
      row.append(
        field("Skill", name, { className: "hunter-skill-name" }),
        field("Years", years, { className: "hunter-skill-years" }),
        field("Level", level, { className: "hunter-skill-level" }),
        remove,
      );
      sync();
      skillRows.push(entry);
      skillList.appendChild(row);
      return entry;
    }

    addSkill.addEventListener("click", () => {
      if (skillRows.length >= MAX_SKILLS) return;
      const entry = skillRow();
      syncSkills();
      setDirty(true);
      entry.name.focus();
    });

    function skillsEditor(items) {
      const section = fieldset("Skills inventory", "hunter-skills");
      section.appendChild(
        el("p", "hunter-hint", "The skills you have, with your years and level. Hunter tailors your resume from them."),
      );
      for (const item of items.slice(0, MAX_SKILLS)) skillRow(item);
      syncSkills();
      section.append(skillList, addSkill, skillsCap);
      return section;
    }

    /** `[{name, years?, level?}]`, rows with no name left out. */
    function skillsPayload() {
      const out = [];
      for (const { name, years, level } of skillRows) {
        const text = name.value.trim();
        if (!text) continue;
        const item = { name: text };
        if (years.value.trim() !== "") item.years = Number(years.value);
        if (level.value) item.level = level.value;
        out.push(item);
      }
      return out;
    }

    // --- About you -----------------------------------------------------------
    const about = fieldset("About you");
    const aboutGrid = el("div", "hunter-grid");
    for (const [name, text, type, autocomplete] of ABOUT_FIELDS) {
      controls[name] = input(type, { name, value: profile[name] ?? "", autocomplete });
      aboutGrid.appendChild(field(text, controls[name], { hint: HINTS[name] || null }));
    }
    const country = (profile.country || "").toUpperCase();
    const countries = byName(COUNTRY_CODES.includes(country) || !country ? COUNTRY_CODES : [...COUNTRY_CODES, country]);
    controls.country = select([["", "Not set"], ...countries], country, { name: "country" });
    controls.country.setAttribute("autocomplete", "country");
    aboutGrid.appendChild(field("Country", controls.country));
    about.appendChild(aboutGrid);

    controls.links = el("textarea", "hunter-input hunter-textarea");
    controls.links.name = "links";
    controls.links.value = linksText(profile.links);
    about.appendChild(
      field("Links", controls.links, {
        hint: "One per line, a name then the address, e.g. GitHub https://github.com/you. Up to 10.",
      }),
    );

    const current = (profile.regions || []).map((code) => String(code).toUpperCase());
    const regions = fieldset("Where you apply", "hunter-regions");
    const regionsLegend = regions.querySelector("legend");
    regionsLegend.id = "hunter-regions-legend";
    const regionsHint = el(
      "p",
      "hunter-hint",
      `Decides which application questions Answers asks you. Up to ${MAX_REGIONS}.`,
    );
    regionsHint.id = "hunter-regions-hint";
    const offered = [...REGION_CODES, ...current.filter((code) => !REGION_CODES.includes(code))];
    controls.regions = multiSelect(
      [
        {
          label: "Regions",
          options: offered.filter((code) => REGION_GROUPS[code]).map((code) => [code, placeName(code)]),
        },
        { label: "Countries", options: byName(offered.filter((code) => !REGION_GROUPS[code])) },
      ],
      current,
      {
        name: "regions",
        max: MAX_REGIONS,
        labelledBy: regionsLegend.id,
        placeholder: "Choose places",
        searchLabel: "Search places by name or code",
        capHint: `You can choose up to ${MAX_REGIONS} places. Remove one to add another.`,
      },
    );
    controls.regions.querySelector('[role="combobox"]').setAttribute("aria-describedby", regionsHint.id);
    regions.append(regionsHint, controls.regions);
    about.appendChild(regions);
    about.appendChild(skillsEditor(profile.skills_inventory || []));

    // --- How Hunter works ----------------------------------------------------
    const how = fieldset("How Hunter works");
    const autoOn = Boolean(automation?.worker_enabled);

    const masterSwitch = el("div", "hunter-master-switch");
    const switchRow = el("label", "hunter-check");
    controls.job_checking_enabled = el("input");
    controls.job_checking_enabled.type = "checkbox";
    controls.job_checking_enabled.name = "job_checking_enabled";
    controls.job_checking_enabled.id = "hunter-job-checking-toggle";
    controls.job_checking_enabled.checked = profile.job_checking_enabled !== false;
    const switchLabel = el("span", "hunter-check-label");
    switchLabel.append(
      el("strong", "", "Check for new jobs (Master switch)"),
      el(
        "span",
        "hunter-hint",
        "When ON, Hunter monitors email alerts and searches for new postings. When OFF, automatic job checking is stopped.",
      ),
    );
    switchRow.append(controls.job_checking_enabled, switchLabel);
    masterSwitch.appendChild(switchRow);
    how.appendChild(masterSwitch);

    how.appendChild(
      automationPanel(
        automation,
        profile,
        { onPause: pauseAll, onResume: resumeAll, onConfirm: confirmAgain },
        discovery,
      ),
    );
    how.appendChild(modePicker(profile.apply_mode, profile.available_modes, autoOn));
    const howGrid = el("div", "hunter-grid");
    const levels = Object.keys(REWRITE_LEVELS).map((level) => [level, rewriteLevelLabel(level)]);
    controls.default_rewrite_level = select(levels, profile.default_rewrite_level, { name: "default_rewrite_level" });
    howGrid.appendChild(
      field("Rewrite level", controls.default_rewrite_level, {
        hint: "How far Hunter may change your resume for a posting.",
      }),
    );
    const formats = [
      ["pdf", "PDF (ATS-friendly, recommended)"],
      ["docx", "Word (.docx)"],
    ];
    controls.preferred_format = select(formats, profile.preferred_format || "pdf", { name: "preferred_format" });
    howGrid.appendChild(
      field("Preferred resume format", controls.preferred_format, {
        hint: "Default format when generating tailored resumes.",
      }),
    );
    if (profile.cover_letter_mode !== undefined) {
      controls.cover_letter_mode = select(COVER, profile.cover_letter_mode, { name: "cover_letter_mode" });
      howGrid.appendChild(field("Cover letters", controls.cover_letter_mode));
    }
    if (profile.auto_min_fit_score !== undefined) {
      howGrid.appendChild(
        field(
          "Minimum fit score for Auto (strong fits)",
          number("auto_min_fit_score", profile.auto_min_fit_score, 0, 100),
          {
            hint: "0 to 100. Auto (strong fits) submits only jobs that score at least this.",
          },
        ),
      );
    }
    how.appendChild(howGrid);

    // --- Job intake -----------------------------------------------------------
    const intake = fieldset("Job intake");
    const intakeGrid = el("div", "hunter-grid");
    intakeGrid.append(
      field("Jobs per day from searches", number("jobs_per_day_searches", profile.jobs_per_day_searches ?? 10, 1, 50), {
        hint: "Max new postings captured per day from board searches (1 to 50).",
      }),
      field("Jobs per day from email alerts", number("jobs_per_day_alerts", profile.jobs_per_day_alerts ?? 10, 0, 50), {
        hint: "0 to 50; 0 turns alert capture off.",
      }),
      field("Auto-fill batch size", number("enrich_batch_size", profile.enrich_batch_size ?? 20, 1, 50), {
        hint: "How many applications the manual Auto-fill button processes per click.",
      }),
    );

    const autoEnrichSwitch = el("div", "hunter-master-switch");
    const autoEnrichRow = el("label", "hunter-check");
    controls.auto_enrich_enabled = el("input");
    controls.auto_enrich_enabled.type = "checkbox";
    controls.auto_enrich_enabled.name = "auto_enrich_enabled";
    controls.auto_enrich_enabled.id = "hunter-auto-enrich-toggle";
    controls.auto_enrich_enabled.checked = Boolean(profile.auto_enrich_enabled);
    const autoEnrichLabel = el("span", "hunter-check-label");
    autoEnrichLabel.append(
      el("strong", "", "Auto-fill details automatically"),
      el(
        "span",
        "hunter-hint",
        "When ON, Hunter automatically queries LinkedIn for missing details right after capturing new postings, with periodic retries.",
      ),
    );
    autoEnrichRow.append(controls.auto_enrich_enabled, autoEnrichLabel);
    autoEnrichSwitch.appendChild(autoEnrichRow);

    intake.append(intakeGrid, autoEnrichSwitch);

    // --- Pace & budget -------------------------------------------------------
    const pace = fieldset("Pace & budget");
    const now = el("div", "hunter-grid");
    now.append(
      field("Mark as no reply after (days)", number("ghost_after_days", profile.ghost_after_days, 7, 180), {
        hint: `An application with no answer after ${profile.ghost_after_days} days is marked as no reply. 7 to 180.`,
      }),
    );
    if (profile.follow_up_after_days !== undefined) {
      now.appendChild(
        field("Suggest a follow-up after (days)", number("follow_up_after_days", profile.follow_up_after_days, 1, 60), {
          hint: "Home lists a follow-up draft this many days after you apply. 1 to 60.",
        }),
      );
    }
    pace.appendChild(now);

    const later = fieldset("Pace and limits", "hunter-pace");
    const laterGrid = el("div", "hunter-grid");
    controls.pace_active_start_min = input("time", {
      name: "pace_active_start_min",
      value: toClock(profile.pace_active_start_min),
    });
    controls.pace_active_end_min = input("time", {
      name: "pace_active_end_min",
      value: toClock(Math.min(profile.pace_active_end_min, 1439)),
    });
    const zone = profile.pace_timezone || "UTC";
    const zones = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : null;
    if (zones) {
      const listed = zones.includes("UTC") ? zones : ["UTC", ...zones];
      controls.pace_timezone = select(
        (listed.includes(zone) ? listed : [zone, ...listed]).map((z) => [z, z]),
        zone,
        {
          name: "pace_timezone",
        },
      );
    } else {
      controls.pace_timezone = input("text", {
        name: "pace_timezone",
        value: zone,
        autocomplete: "off",
        spellcheck: "false",
      });
    }
    laterGrid.append(
      field("Applications per day", number("pace_max_per_day", profile.pace_max_per_day, 1, 25)),
      field(
        "Minutes between applications",
        number("pace_min_interval_minutes", profile.pace_min_interval_minutes, 15, 1440),
      ),
      field("Active from", controls.pace_active_start_min),
      field("Active until", controls.pace_active_end_min),
      field("Time zone", controls.pace_timezone, {
        hint: zones ? null : 'An IANA time zone, e.g. "America/New_York".',
      }),
      field("Applications per company in 30 days", number("per_company_cap_30d", profile.per_company_cap_30d, 1, 5)),
      field("Open applications per company", number("max_open_per_company", profile.max_open_per_company, 1, 10)),
      field("Ready-to-submit backlog", number("max_ready_backlog", profile.max_ready_backlog, 1, 100)),
    );
    later.appendChild(laterGrid);
    const days = fieldset("Active days", "hunter-days");
    const dayList = el("div", "hunter-inline-checks");
    DAYS.forEach((day, bit) => {
      dayList.appendChild(checkbox("pace_active_days", 1 << bit, day, (Number(profile.pace_active_days) >> bit) & 1));
    });
    days.appendChild(dayList);
    later.appendChild(days);
    later.appendChild(pacePreview(automation, profile));
    pace.appendChild(later);

    const save = button("Save profile", { variant: "primary", iconName: "check", type: "submit" });
    form.append(about, how, intake, pace, save, status);

    form.addEventListener("input", () => setDirty(true));
    form.addEventListener("change", () => setDirty(true));

    function payload() {
      const data = {};
      for (const [name] of ABOUT_FIELDS) {
        let value = controls[name].value.trim();
        if (name === "phone_e164") value = value.replace(/[\s().-]/g, "");
        data[name] = value || null;
      }
      if (!data.contact_email) delete data.contact_email;
      data.country = controls.country.value || null;
      data.links = parseLinks(controls.links.value);
      data.regions = controls.regions.values;
      data.skills_inventory = skillsPayload();
      const mode = form.querySelector('input[name="apply_mode"]:checked');
      if (mode) data.apply_mode = mode.value;
      if (controls.job_checking_enabled) data.job_checking_enabled = controls.job_checking_enabled.checked;
      if (controls.auto_enrich_enabled) data.auto_enrich_enabled = controls.auto_enrich_enabled.checked;
      data.default_rewrite_level = Number(controls.default_rewrite_level.value);
      if (controls.preferred_format) data.preferred_format = controls.preferred_format.value;
      if (controls.cover_letter_mode) data.cover_letter_mode = controls.cover_letter_mode.value;
      for (const name of [
        "auto_min_fit_score",
        "pace_max_per_day",
        "pace_min_interval_minutes",
        "per_company_cap_30d",
        "max_open_per_company",
        "max_ready_backlog",
        "ghost_after_days",
        "follow_up_after_days",
        "jobs_per_day_searches",
        "jobs_per_day_alerts",
        "enrich_batch_size",
      ]) {
        if (controls[name] && controls[name].value !== "") data[name] = Number(controls[name].value);
      }
      for (const name of ["parse_max_tokens", "tailor_max_tokens"]) {
        if (controls[name]) {
          data[name] = controls[name].value.trim() !== "" ? Number(controls[name].value) : null;
        }
      }
      if (controls.ai_daily_budget_usd && controls.ai_daily_budget_usd.value !== "") {
        data.ai_daily_budget_usd = Number(controls.ai_daily_budget_usd.value).toFixed(2);
      }
      data.pace_active_start_min = fromClock(controls.pace_active_start_min.value, profile.pace_active_start_min);
      const end = controls.pace_active_end_min.value;
      data.pace_active_end_min = end === "23:59" ? 1440 : fromClock(end, profile.pace_active_end_min);
      data.pace_timezone = controls.pace_timezone.value.trim();
      data.pace_active_days = [...form.querySelectorAll('input[name="pace_active_days"]:checked')].reduce(
        (mask, box) => mask | Number(box.value),
        0,
      );
      return data;
    }

    const modeRadio = (mode) => form.querySelector(`input[name="apply_mode"][value="${mode}"]`);

    /** PUT the form. With `ack`, the terms were accepted: the body says so
     *  and a step-up refusal asks once and retries once. */
    async function saveProfile({ ack = false } = {}) {
      showMessage(status, "");
      if (blocked()) return false;
      const data = payload();
      if (!data.pace_active_days) {
        const first = form.querySelector('input[name="pace_active_days"]');
        first.setAttribute("aria-invalid", "true");
        first.focus();
        showMessage(status, "Choose at least one active day.", "error");
        return false;
      }
      if (ack) data.automation_terms_ack = true;
      const request = () => send(`${API_BASE}/hunter/profile`, { method: "PUT", json: data, form });
      const mine = seq;
      const result = await busy(save, () =>
        ack ? withStepUp(ctx.user, request, { current: () => mine === seq }) : request(),
      );
      if (mine !== seq) return false;
      if (result === null) {
        showMessage(status, "Nothing was saved: the confirmation was cancelled.", "info");
        return false;
      }
      if (isDenied(result)) {
        ctx.onDenied?.();
        return false;
      }
      if (!result.ok) {
        showMessage(status, result.message, "error");
        return false;
      }
      for (const node of form.querySelectorAll('[aria-invalid="true"]')) node.removeAttribute("aria-invalid");
      const before = profile.apply_mode;
      profile = result.data || profile;
      setDirty(false);
      ctx.onProfile?.(result.data);
      // Regions decide which questions apply; the setup checklist counts them.
      ctx.invalidate?.("answers");
      ctx.invalidate?.("pipeline");
      if (profile.apply_mode !== before) {
        // The automation section and the preview follow the new mode.
        await load();
        announce(`Profile saved. Mode: ${applyModeLabel(profile.apply_mode)}.`, "ok");
        root.querySelector(`#hunter-mode-${profile.apply_mode}`)?.focus();
      } else {
        announce("Profile saved.", "ok");
      }
      return true;
    }

    /** Turning an auto mode on: the terms, then the save (and step-up). A
     *  cancel or a refusal puts the saved mode back. */
    async function enableAuto(mode) {
      if (blocked()) {
        const previous = modeRadio(profile.apply_mode);
        if (previous) previous.checked = true;
        return;
      }
      const accepted = await termsDialog({ mode });
      if (accepted && (await saveProfile({ ack: true }))) return;
      if (!form.isConnected) return;
      const previous = modeRadio(profile.apply_mode);
      if (previous) previous.checked = true;
      if (!accepted) announce("Automatic submission was not turned on.");
    }

    form.addEventListener("change", (event) => {
      const target = event.target;
      if (target?.name !== "apply_mode" || !target.checked) return;
      if (needsTerms(target.value, profile.apply_mode)) enableAuto(target.value);
    });

    form.addEventListener("submit", (event) => {
      event.preventDefault();
      const mode = form.querySelector('input[name="apply_mode"]:checked')?.value;
      if (needsTerms(mode, profile.apply_mode)) enableAuto(mode);
      else saveProfile();
    });

    body.appendChild(form);
    root.replaceChildren(node, aiHost);
    setDirty(false);
  }

  // --- Automation actions (R61, R84) ----------------------------------------

  /** One automation POST, `btn` busy; on success the tab reloads and says
   *  `done`. Errors sit in the automation section's slot. */
  async function automationAction(btn, slot, request, done) {
    const mine = seq;
    const result = await busy(btn, request);
    if (mine !== seq) return;
    if (result === null) {
      showMessage(slot, "Nothing changed: the confirmation was cancelled.", "info");
      return;
    }
    if (isDenied(result)) {
      ctx.onDenied?.();
      return;
    }
    if (!result.ok) {
      showMessage(slot, result.message, "error");
      return;
    }
    await load();
    announce(done, "ok");
    const heading = root.querySelector("#hunter-automation-title");
    if (heading) {
      heading.tabIndex = -1;
      heading.focus();
    }
  }

  function pauseAll(btn, slot) {
    return automationAction(
      btn,
      slot,
      () => send(`${API_BASE}/hunter/automation/pause`, { method: "POST" }),
      "Hunter is paused. Nothing is submitted until you resume.",
    );
  }

  function resumeAll(btn, slot) {
    const mine = seq;
    return automationAction(
      btn,
      slot,
      () =>
        withStepUp(ctx.user, () => send(`${API_BASE}/hunter/automation/resume`, { method: "POST" }), {
          current: () => mine === seq,
        }),
      "Hunter resumed.",
    );
  }

  async function confirmAgain(btn, slot) {
    if (!(await termsDialog({ again: true }))) return;
    const mine = seq;
    await automationAction(
      btn,
      slot,
      () =>
        withStepUp(
          ctx.user,
          () => send(`${API_BASE}/hunter/automation/confirm`, { method: "POST", json: { automation_terms_ack: true } }),
          { current: () => mine === seq },
        ),
      "Consent to automatic submission confirmed for another 30 days.",
    );
  }

  async function load() {
    const mine = ++seq;
    ctx.setBeforeRefresh?.(beforeRefresh);
    if (!root.childNodes.length) root.replaceChildren(skeleton(6));
    const [result, automation, discovery] = await Promise.all([
      send(`${API_BASE}/hunter/profile`),
      send(`${API_BASE}/hunter/automation/status`),
      // Only Autonomous mode's "still waiting" list reads it; a failure hides that list.
      send(`${API_BASE}/hunter/discovery/status`),
    ]);
    if (mine !== seq) return false;
    if (isDenied(result) || isDenied(automation)) {
      clear();
      ctx.onDenied?.();
      return false;
    }
    if (!result.ok) {
      root.replaceChildren(failureCard("Profile", "sliders", () => load()));
      return false;
    }
    ctx.onProfile?.(result.data);
    // A failed status only keeps the auto modes unavailable: it is not the page.
    render(result.data, automation.ok ? automation.data : null, discovery.ok ? discovery.data : null);
    await aiKeys.load();
    return mine === seq;
  }

  /* Sign-out or a lost role: the edits go, and with them the unload guard.
     The next edit after a reload arms it again. */
  function clear() {
    seq += 1;
    dismissStepUp();
    setDirty(false);
    aiKeys.clear();
    root.replaceChildren();
  }

  return { load, clear };
}
