"""The form engine the vendor adapters share (R66-R68).

A vendor module is a `FormAdapter` subclass that declares data: its apply
hosts, the hosts its form loads, and the selectors and patterns that find a
closed posting, a CAPTCHA, the submit button, the submit request, validation
errors, the confirmation and a post-submit security code. The engine does the
rest, in R66's order:

1. open the form; a closed posting -> `Manual('posting_closed')`; a *visible*
   CAPTCHA or challenge -> `Manual('captcha_present')` (never solved, never
   waited out);
2. enumerate the visible controls of the main frame - never a child frame, so
   an embedded form from another origin is never typed into - with a label,
   a type the broker understands, options and required-ness;
3. standard identity fields come from `profile_fields`; every other field goes
   through `resolve_fields` (<= 120 per call);
4. a required field that is `missing` or `consent_unseen`, or a required
   identity field the profile lacks, ends the run as `NeedsInput` **before a
   keystroke**; an optional one is left blank. A consent is ticked only on a
   saved answer to that exact wording, which only the broker can say;
5. fill, upload the locked resume from memory (`{name, mimeType, buffer}`, no
   temp file), `prepare_click` (the runner's pre-click check and journal),
   click, and classify from the page and the request log (R67).

The helpers below (`enumerate_fields`, `identity_key`, `plan_fill`,
`apply_fill`, `upload_document`, `form_schema_sha256`) are importable on
their own: the Workday adapter (S22) walks its stages with them.

Nothing here logs or stores a value, a label, a URL's query string or a
screenshot. The proof carries R68's keys only, and `form_schema_sha256` is a
hash of the (label, type, required) tuples - never of what was entered.
"""

import asyncio
import hashlib
import json
import re
from dataclasses import dataclass, field
from datetime import datetime, timezone
from re import Pattern
from typing import Any, Awaitable, Callable, ClassVar, Iterable, Optional
from urllib.parse import urlsplit

from server.hunter_worker import guard
from server.hunter_worker.adapters.base import (
    Adapter,
    Manual,
    NeedsInput,
    Outcome,
    Retry,
    RunContext,
    StopJob,
    Submitted,
    Uncertain,
)

RESOLVE_BATCH = 120
LABEL_LIMIT = 1000
OPTION_LIMIT = 200
CONFIRMATION_WAIT_SECONDS = 45.0
READY_TIMEOUT_MS = 15_000
POLL_SECONDS = 0.25
CODE_POLL_SECONDS = 5.0
# A validation message that shows with no submit request on the wire this
# long after the click is the form refusing, not a slow request.
VALIDATION_GRACE_SECONDS = 1.0
# Real application forms have tens of controls. A page with more is not one, and
# enumerating it would cost the API a broker round trip per hundred fields.
MAX_CONTROLS = 400

# The broker's field types (R52). `consent`/`attestation` and `eeo` are what
# make it apply the saved-answer-only and special-category rules.
TEXT, TEXTAREA, SELECT, RADIO, CHECKBOX, FILE = "text", "textarea", "select", "radio", "checkbox", "file"
CONSENT, ATTESTATION, EEO = "consent", "attestation", "eeo"

_ATTESTATION = re.compile(r"\b(i (hereby )?(certify|attest)|is (true|accurate) and complete|true and correct)\b", re.I)
_CONSENT = re.compile(
    r"\b(i (have read|agree|acknowledge|consent|accept|understand|confirm)|by (checking|submitting|clicking)"
    r"|privacy (policy|notice)|terms (of|and) )",
    re.I,
)
_EEO = re.compile(
    r"\b(gender|race|racial|ethnicity|ethnic|hispanic|latin[oax]|veteran|disabilit(y|ies)|disabled"
    r"|sexual orientation|transgender)\b",
    re.I,
)
_RESUME = re.compile(r"\b(resume|résumé|cv|curriculum vitae)\b", re.I)
_TRUTHY = frozenset({
    "yes", "y", "true", "1", "on", "checked", "agree", "i agree", "accept", "accepted", "i accept",
    "acknowledged", "i acknowledge", "i consent", "consent",
})
_YES_NO = re.compile(r"^(yes|no)\b", re.I)
_DECLINE = re.compile(r"decline|not wish|prefer not|don't wish|do not wish|choose not", re.I)
_TRAILING_MARK = re.compile(r"[\s*✱]+$")

# Identity fields (R52's `profile_fields`), by autocomplete token, then by a
# control's name or id, then by its whole label. A whole-label match only, so
# "Why do you want to work at this company?" is never taken for a company.
AUTOCOMPLETE_KEYS = {
    "given-name": "first_name", "family-name": "last_name", "name": "full_name", "email": "email",
    "tel": "phone", "tel-national": "phone", "address-level2": "city", "address-level1": "region",
    "postal-code": "postal_code", "country-name": "country", "organization": "current_employer",
    "organization-title": "current_title",
}
NAME_KEYS = {
    "first_name": "first_name", "firstname": "first_name", "last_name": "last_name", "lastname": "last_name",
    "name": "full_name", "full_name": "full_name", "fullname": "full_name", "email": "email",
    "phone": "phone", "org": "current_employer", "company": "current_employer", "current_company": "current_employer",
    "location": "location", "urls[linkedin]": "linkedin", "urls[github]": "github", "urls[portfolio]": "website",
    "urls[other]": "website", "linkedin": "linkedin", "github": "github", "website": "website",
}
LABEL_KEYS: tuple[tuple[Pattern, str], ...] = tuple((re.compile(pattern, re.I), key) for pattern, key in (
    (r"(legal )?first name|given name|first", "first_name"),
    (r"(legal )?last name|surname|family name|last", "last_name"),
    (r"(legal |full )?name|your name", "full_name"),
    (r"(e-?mail|email address)", "email"),
    (r"(phone|phone number|mobile|mobile phone|telephone)", "phone"),
    (r"linkedin( profile| url)?", "linkedin"),
    (r"github( profile| url)?", "github"),
    (r"(personal )?(website|portfolio|portfolio url|website url|site)", "website"),
    (r"(current )?(company|employer|organi[sz]ation)", "current_employer"),
    (r"(current )?(job )?title", "current_title"),
    (r"(current )?(location|city)", "location"),
    (r"(postal code|zip|zip code)", "postal_code"),
    (r"country", "country"),
))


@dataclass
class FormField:
    """One question on the page. `kind` is what the DOM is (how to fill it);
    `type` is what the broker is told (how to answer it)."""

    ref: str
    kind: str
    type: str
    label: str
    required: bool
    options: list[str] = field(default_factory=list)
    multiple: bool = False
    name: str = ""
    autocomplete: str = ""
    resume: bool = False
    cut: bool = False

    def for_broker(self) -> dict[str, Any]:
        item: dict[str, Any] = {"ref": self.ref, "label": self.label, "type": self.type, "required": self.required}
        if self.options:
            item["options"] = self.options
        return item

    def question(self) -> dict[str, Any]:
        item: dict[str, Any] = {"label": self.label, "type": self.type, "required": self.required}
        if self.options:
            item["options"] = self.options
        return item


@dataclass
class Fill:
    """One action on one field: text to type, option indexes to choose, or a
    checkbox to tick."""

    field: FormField
    text: Optional[str] = None
    choose: tuple[int, ...] = ()
    tick: bool = False


@dataclass
class FillPlan:
    fills: list[Fill] = field(default_factory=list)
    questions: list[dict[str, Any]] = field(default_factory=list)
    unfillable: int = 0
    resume: Optional[FormField] = None
    answers_count: int = 0


@dataclass(frozen=True)
class ScanConfig:
    """Where the engine looks: the form root, the vendor's question wrapper
    and its label (for a group without a fieldset), EEO containers and resume
    inputs."""

    root: str = "form"
    question: str = ""
    question_label: str = ""
    eeo: tuple[str, ...] = ()
    resume: tuple[str, ...] = ()


@dataclass(frozen=True)
class SubmitRequest:
    """The request that actually sends an application: the method, the hosts
    it may go to (None means the vendor's apply hosts) and a path pattern."""

    path: Pattern
    method: str = "POST"
    hosts: Optional[frozenset] = None


# Runs in the main frame only. Marks each control with `data-hunter-ref` (and
# a group's members with `data-hunter-option`) so the fill finds it again.
_ENUMERATE = r"""
(cfg) => {
  // A page (or an earlier pass) may carry these attributes already: only this pass's marks may steer the fill.
  document.querySelectorAll("[data-hunter-ref], [data-hunter-option]").forEach((n) => {
    n.removeAttribute("data-hunter-ref");
    n.removeAttribute("data-hunter-option");
  });
  const root = (cfg.root && document.querySelector(cfg.root)) || document.body;
  const clean = (t) => (t || "").replace(/\s+/g, " ").trim();
  const shown = (el) => {
    if (!el || !el.isConnected) return false;
    const style = getComputedStyle(el);
    if (style.display === "none" || style.visibility === "hidden") return false;
    return el.getClientRects().length > 0;
  };
  const textOf = (el) => {
    const copy = el.cloneNode(true);
    copy.querySelectorAll("input, select, textarea, option, button, script, style").forEach((n) => n.remove());
    return clean(copy.textContent);
  };
  const byIds = (ids) => clean((ids || "").split(/\s+/).map((id) => {
    const node = id ? document.getElementById(id) : null;
    return node ? textOf(node) : "";
  }).join(" "));
  const questionLabel = (el) => {
    const box = cfg.question ? el.closest(cfg.question) : null;
    const node = box && cfg.questionLabel ? box.querySelector(cfg.questionLabel) : null;
    return node ? textOf(node) : "";
  };
  const labelOf = (el) => {
    const ids = el.getAttribute("aria-labelledby");
    if (ids) { const text = byIds(ids); if (text) return text; }
    if (el.labels && el.labels.length) { const text = textOf(el.labels[0]); if (text) return text; }
    const aria = clean(el.getAttribute("aria-label"));
    if (aria) return aria;
    const question = questionLabel(el);
    if (question) return question;
    return clean(el.getAttribute("placeholder"));
  };
  const groupOf = (el) => {
    const box = el.closest("fieldset, [role=group], [role=radiogroup]");
    if (box && root.contains(box)) {
      let label = byIds(box.getAttribute("aria-labelledby"));
      if (!label) label = clean(box.getAttribute("aria-label"));
      if (!label) { const legend = box.querySelector("legend"); if (legend) label = textOf(legend); }
      if (label) return { box, label };
    }
    return { box: cfg.question ? el.closest(cfg.question) : null, label: questionLabel(el) };
  };
  const marked = (label) => /[*✱]\s*$/.test(label);
  const requiredOf = (el) => el.required || el.getAttribute("aria-required") === "true";
  const within = (el, selectors) => (selectors || []).some((s) => el.closest(s));
  const skip = new Set(["hidden", "submit", "button", "reset", "image"]);
  const controls = Array.from(root.querySelectorAll("input, select, textarea"));
  if (controls.length > cfg.maxControls) return null;
  const seen = new Set();
  const out = [];
  let n = 0;
  for (const el of controls) {
    if (seen.has(el) || el.disabled) continue;
    const type = (el.getAttribute("type") || "text").toLowerCase();
    const tag = el.tagName.toLowerCase();
    if (tag === "input" && skip.has(type)) continue;
    if (type !== "file" && !shown(el)) continue;
    const ref = "h" + (++n);
    const base = {
      ref, name: el.getAttribute("name") || el.id || "", autocomplete: (el.getAttribute("autocomplete") || "").toLowerCase(),
      eeo: within(el, cfg.eeo), resume: (cfg.resume || []).some((s) => el.matches(s)), multiple: false, options: [],
    };
    if (tag === "input" && (type === "radio" || type === "checkbox")) {
      const group = groupOf(el);
      let members = [el];
      if (el.name) {
        members = controls.filter((c) => c.type === type && c.name === el.name && !c.disabled && shown(c));
      } else if (group.box) {
        members = Array.from(group.box.querySelectorAll("input[type=" + type + "]")).filter((c) => !c.disabled && shown(c));
      }
      if (type === "radio" || members.length > 1) {
        members.forEach((m, i) => { seen.add(m); m.setAttribute("data-hunter-ref", ref); m.setAttribute("data-hunter-option", String(i)); });
        const label = group.label || labelOf(members[0]);
        out.push({ ...base, kind: type === "radio" ? "radio" : "checkboxes", label, multiple: type === "checkbox",
          required: members.some(requiredOf) || (group.box && group.box.getAttribute("aria-required") === "true") || marked(label),
          eeo: members.some((m) => within(m, cfg.eeo)), options: members.map(labelOf) });
        continue;
      }
      seen.add(el);
      el.setAttribute("data-hunter-ref", ref);
      const label = labelOf(el) || group.label;
      out.push({ ...base, kind: "checkbox", label, required: requiredOf(el) || marked(label) });
      continue;
    }
    seen.add(el);
    el.setAttribute("data-hunter-ref", ref);
    const label = labelOf(el);
    const item = { ...base, label, required: requiredOf(el) || marked(label) };
    if (tag === "select") {
      item.kind = "select";
      item.multiple = el.multiple;
      item.options = Array.from(el.options).filter((o) => o.value !== "" && !o.disabled).map((o) => clean(o.textContent));
    } else if (tag === "textarea") {
      item.kind = "textarea";
    } else if (type === "file") {
      item.kind = "file";
    } else {
      item.kind = "text";
    }
    out.push(item);
  }
  return out;
}
"""


def clean_label(text: Any) -> str:
    """A label without its required-marker, whitespace-folded and capped.

    A label over the cap ends in an ellipsis for the person reading it. The marker is NOT part of what a
    wording hash sees (normalisation drops punctuation), so `was_cut` tells the caller, and `plan_fill`
    never sends a cut consent, attestation or special-category label for an answer."""
    label = _TRAILING_MARK.sub("", re.sub(r"\s+", " ", text if isinstance(text, str) else "").strip())
    return label if len(label) <= LABEL_LIMIT else label[: LABEL_LIMIT - 1].rstrip() + "…"


def was_cut(label: str) -> bool:
    """Whether `clean_label` shortened this label (it ends in its ellipsis, below the cap)."""
    return label.endswith("…") and LABEL_LIMIT - 1 <= len(label) <= LABEL_LIMIT


def broker_type(kind: str, label: str, eeo: bool) -> str:
    if kind == "file":
        return FILE
    if kind == "checkbox":
        # Before the EEO test: an agreement that merely mentions "disability" or
        # "veteran" is still an agreement, and an agreement is ticked only after its
        # text has been reviewed (R73), which the special-category path would skip.
        if _ATTESTATION.search(label):
            return ATTESTATION
        if _CONSENT.search(label):
            return CONSENT
    if eeo or _EEO.search(label):
        return EEO
    if kind == "checkbox":
        return CHECKBOX
    if kind == "checkboxes":
        return CHECKBOX
    return kind


class FormTooLarge(Exception):
    """The page has more controls than any application form: it is not one."""


async def enumerate_fields(page: Any, config: ScanConfig) -> list[FormField]:
    """The visible controls of the page's main frame, as `FormField`s. Raises
    `FormTooLarge` above `MAX_CONTROLS`, before any work is done on them."""
    raw = await page.evaluate(_ENUMERATE, {
        "root": config.root, "question": config.question, "questionLabel": config.question_label,
        "eeo": list(config.eeo), "resume": list(config.resume), "maxControls": MAX_CONTROLS,
    })
    if raw is None:
        raise FormTooLarge()
    fields = []
    for item in raw or []:
        label = clean_label(item.get("label"))
        kind = item.get("kind") or "text"
        resume = kind == "file" and bool(item.get("resume") or _RESUME.search(label) or _RESUME.search(item.get("name") or ""))
        fields.append(FormField(
            ref=item["ref"], kind=kind, type=broker_type(kind, label, bool(item.get("eeo"))), label=label,
            required=bool(item.get("required")), options=[clean_label(o)[:OPTION_LIMIT] for o in item.get("options") or []],
            multiple=bool(item.get("multiple")), name=(item.get("name") or "")[:200],
            autocomplete=item.get("autocomplete") or "", resume=resume, cut=was_cut(label),
        ))
    return fields


def identity_key(form_field: FormField, names: Optional[dict[str, str]] = None) -> Optional[str]:
    """The `profile_fields` key a text field asks for, or None."""
    if form_field.kind != "text" or form_field.type == EEO:
        return None
    for token in form_field.autocomplete.split():
        if token in AUTOCOMPLETE_KEYS:
            return AUTOCOMPLETE_KEYS[token]
    name = form_field.name.lower()
    for table in (names or {}, NAME_KEYS):
        if name in table:
            return table[name]
    label = re.sub(r"[^\w\s-]", "", form_field.label).strip()
    for pattern, key in LABEL_KEYS:
        if pattern.fullmatch(label):
            return key
    return None


def _link(links: Any, wanted: str) -> Optional[str]:
    entries = [entry for entry in (links or []) if isinstance(entry, dict) and isinstance(entry.get("url"), str)]
    for entry in entries:
        if wanted in (entry.get("label") or "").lower() or wanted in entry["url"].lower():
            return entry["url"]
    if wanted == "website":
        others = [e["url"] for e in entries if not any(s in e["url"].lower() for s in ("linkedin", "github"))]
        return others[0] if others else None
    return None


def identity_value(profile: dict[str, Any], key: str) -> Optional[str]:
    """The profile's value for an identity key, or None when it has none."""
    def text(name):
        value = profile.get(name)
        return value.strip() if isinstance(value, str) and value.strip() else None

    if key == "full_name":
        parts = [text("first_name"), text("last_name")]
        return " ".join(p for p in parts if p) or None
    if key == "location":
        parts = [text("city"), text("region"), text("country")]
        return ", ".join(p for p in parts if p) or None
    if key in ("linkedin", "github", "website"):
        return _link(profile.get("links"), key)
    return text(key)


def match_option(options: list[str], value: Any) -> Optional[int]:
    """The index of the option `value` names: exact (case-folded), then a
    yes/no answer onto an option that starts with it."""
    if isinstance(value, bool):
        value = "yes" if value else "no"
    if not isinstance(value, (str, int, float)):
        return None
    wanted = str(value).strip().casefold()
    for index, option in enumerate(options):
        if option.casefold() == wanted:
            return index
    if wanted in ("yes", "no"):
        for index, option in enumerate(options):
            found = _YES_NO.match(option)
            if found and found.group(1).casefold() == wanted:
                return index
    return None


def decline_index(options: list[str]) -> Optional[int]:
    for index, option in enumerate(options):
        if _DECLINE.search(option):
            return index
    return None


def _values(value: Any) -> list[Any]:
    if isinstance(value, (list, tuple)):
        return list(value)
    if isinstance(value, str) and ";" in value:
        return [part.strip() for part in value.split(";") if part.strip()]
    return [value]


def fill_for(form_field: FormField, value: Any) -> Optional[Fill]:
    """How to put `value` into the field, or None when it cannot go there
    (an option the form does not offer)."""
    if value is None or value == "" or value == []:
        return None
    kind = form_field.kind
    if kind in ("text", "textarea"):
        text = "; ".join(str(v) for v in value) if isinstance(value, (list, tuple)) else str(value)
        return Fill(form_field, text=text)
    if kind == "checkbox":
        ticked = value is True or (isinstance(value, str) and (
            value.strip().casefold() in _TRUTHY or value.strip().casefold() == form_field.label.casefold()
        ))
        return Fill(form_field, tick=ticked)
    if kind in ("select", "radio", "checkboxes"):
        values = _values(value) if (form_field.multiple or kind == "checkboxes") else [value]
        indexes = [match_option(form_field.options, v) for v in values]
        if not indexes or any(index is None for index in indexes):
            return None
        return Fill(form_field, choose=tuple(dict.fromkeys(indexes)))
    return None


async def plan_fill(
    fields: list[FormField],
    profile: dict[str, Any],
    resolve: Callable[[list[dict]], Awaitable[list[dict]]],
    names: Optional[dict[str, str]] = None,
) -> FillPlan:
    """Every decision before a keystroke: what to type where, and which
    required questions nobody has answered."""
    plan = FillPlan()
    to_resolve: list[FormField] = []
    for form_field in fields:
        if form_field.kind == "file":
            if form_field.resume and plan.resume is None:
                plan.resume = form_field
            elif form_field.required:
                # A required upload other than the resume (a cover letter, a
                # transcript): nothing approved covers it.
                plan.unfillable += 1
            continue
        key = identity_key(form_field, names)
        if key is not None:
            value = identity_value(profile or {}, key)
            if value is not None:
                plan.fills.append(Fill(form_field, text=value))
            elif form_field.required:
                plan.questions.append(form_field.question())
            continue
        if form_field.cut and form_field.type in (CONSENT, ATTESTATION, EEO):
            # Only the first 1,000 characters were read, and an answer is matched on the wording: text that
            # was cut can match another form that merely starts the same way. A required one is the
            # user's to finish; an optional one stays blank.
            if form_field.required:
                plan.unfillable += 1
            continue
        to_resolve.append(form_field)

    for start in range(0, len(to_resolve), RESOLVE_BATCH):
        batch = to_resolve[start:start + RESOLVE_BATCH]
        replies = await resolve([f.for_broker() for f in batch])
        answered = {reply.get("ref"): reply for reply in replies or [] if isinstance(reply, dict)}
        for form_field in batch:
            reply = answered.get(form_field.ref) or {"status": "missing"}
            status = reply.get("status")
            if status == "value":
                fill = fill_for(form_field, reply.get("value"))
                if fill is None:
                    if form_field.required:
                        plan.unfillable += 1
                    continue
                plan.fills.append(fill)
                plan.answers_count += 1
            elif status == "decline":
                index = match_option(form_field.options, reply.get("value")) if reply.get("value") else None
                if index is None:
                    index = decline_index(form_field.options)
                if index is not None:
                    plan.fills.append(Fill(form_field, choose=(index,)))
                    plan.answers_count += 1
                # No decline option: an optional field stays blank; a
                # required one is the form's to refuse.
            elif form_field.required:
                # `missing`, `consent_unseen` or anything unexpected.
                plan.questions.append(form_field.question())
    return plan


def _locator(page: Any, form_field: FormField, option: Optional[int] = None) -> Any:
    selector = f'[data-hunter-ref="{form_field.ref}"]'
    if option is not None:
        selector += f'[data-hunter-option="{option}"]'
    return page.locator(selector).first


async def apply_fill(page: Any, fills: Iterable[Fill]) -> None:
    for fill in fills:
        form_field = fill.field
        if fill.text is not None:
            await _locator(page, form_field).fill(fill.text)
        elif form_field.kind == "checkbox":
            if fill.tick:
                await _locator(page, form_field).check()
        elif form_field.kind == "select":
            labels = [form_field.options[i] for i in fill.choose]
            await _locator(page, form_field).select_option(label=labels if form_field.multiple else labels[0])
        else:
            for index in fill.choose:
                await _locator(page, form_field, index).check()


async def upload_document(page: Any, form_field: FormField, document: Any) -> None:
    """The locked resume, from memory: the unit's filesystem is read-only and
    nothing is written to disk."""
    await _locator(page, form_field).set_input_files({
        "name": document.filename or "resume.pdf",
        "mimeType": document.mime or "application/pdf",
        "buffer": bytes(document.content),
    })


def checked_document(document: Any) -> Any:
    """The document, after checking its bytes still hash to the locked row's
    sha256 (the runner checked it on read; this is the second look)."""
    if document is None or not getattr(document, "locked", False):
        raise StopJob("document_mismatch")
    if hashlib.sha256(bytes(document.content)).hexdigest() != document.sha256:
        raise StopJob("document_mismatch")
    return document


def form_schema_sha256(fields: Iterable[FormField]) -> str:
    """A hash of the form's shape - sorted (label, type, required) - never of
    an entered value."""
    shape = sorted([f.label, f.type, bool(f.required)] for f in fields)
    return hashlib.sha256(json.dumps(shape, ensure_ascii=False, separators=(",", ":")).encode("utf-8")).hexdigest()


async def any_visible(page: Any, selectors: Iterable[str], min_size: float = 0) -> bool:
    for selector in selectors:
        try:
            locator = page.locator(selector)
            for index in range(min(await locator.count(), 10)):
                item = locator.nth(index)
                if not await item.is_visible():
                    continue
                if min_size:
                    box = await item.bounding_box()
                    if not box or box["width"] < min_size or box["height"] < min_size:
                        continue
                return True
        except Exception:  # noqa: BLE001 - a page mid-navigation has nothing to show yet
            continue
    return False


async def _first_visible(page: Any, selectors: Iterable[str]) -> Any:
    for selector in selectors:
        try:
            locator = page.locator(selector)
            for index in range(min(await locator.count(), 10)):
                if await locator.nth(index).is_visible():
                    return locator.nth(index)
        except Exception:  # noqa: BLE001 - as above
            continue
    return None


def _now_iso() -> str:
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


class FormAdapter(Adapter):
    """A vendor's public application form, driven by declared data."""

    apply_hosts: ClassVar[frozenset[str]] = frozenset()
    asset_hosts: ClassVar[frozenset[str]] = frozenset()
    captcha_hosts: ClassVar[frozenset[str]] = frozenset()

    scan: ClassVar[ScanConfig] = ScanConfig()
    ready_selector: ClassVar[str] = "form"
    identity_names: ClassVar[dict[str, str]] = {}
    closed_selectors: ClassVar[tuple[str, ...]] = ()
    closed_text: ClassVar[Optional[Pattern]] = None
    # A widget or challenge a person would have to solve. An invisible
    # widget's badge is not one; only a visible frame of real size counts.
    captcha_selectors: ClassVar[tuple[str, ...]] = ()
    submit_selectors: ClassVar[tuple[str, ...]] = ('button[type="submit"]', 'input[type="submit"]')
    submit_requests: ClassVar[tuple[SubmitRequest, ...]] = ()
    validation_selectors: ClassVar[tuple[str, ...]] = ('[aria-invalid="true"]',)
    confirmation_path: ClassVar[Optional[Pattern]] = None
    confirmation_selectors: ClassVar[tuple[str, ...]] = ("main", "body")
    confirmation_text: ClassVar[Pattern] = re.compile(r"thank you for applying|application (has been )?(submitted|received)", re.I)
    # Selectors whose text may read like a confirmation without being the adapter's own proof of one. A match
    # never makes a run `Submitted`; it vetoes "not sent" (the run ends `Uncertain` instead), because a page
    # that reads like a success is no place to tell the user to submit by hand.
    confirmation_hint_selectors: ClassVar[tuple[str, ...]] = ()
    # True where the page's text can look like a confirmation before anything was sent.
    confirmation_needs_request: ClassVar[bool] = False
    code_selectors: ClassVar[tuple[str, ...]] = (
        'input[autocomplete="one-time-code"]', 'input[name="security_code"]', 'input[name="verification_code"]',
    )
    code_submit_selectors: ClassVar[tuple[str, ...]] = ('button[type="submit"]', 'input[type="submit"]')

    def __init__(
        self, *, confirmation_wait_seconds: float = CONFIRMATION_WAIT_SECONDS,
        code_poll_seconds: float = CODE_POLL_SECONDS, ready_timeout_ms: int = READY_TIMEOUT_MS,
    ):
        self.confirmation_wait_seconds = confirmation_wait_seconds
        self.code_poll_seconds = code_poll_seconds
        self.ready_timeout_ms = ready_timeout_ms

    def __init_subclass__(cls, **kwargs):
        super().__init_subclass__(**kwargs)
        # What the browser guard allows (R65): the vendor's own hosts plus the
        # ones its form loads. Declared, never discovered.
        cls.hosts = frozenset(cls.apply_hosts | cls.asset_hosts | cls.captcha_hosts)

    # --- vendor hooks -------------------------------------------------------------------

    def form_url(self, apply_url: str) -> str:
        """Where the form is, given the apply URL (a posting page, usually)."""
        return apply_url

    # --- detection ----------------------------------------------------------------------

    def on_apply_host(self, page: Any) -> bool:
        """Whether the main frame is on one of the vendor's apply hosts. Checked before any value is typed
        and before the click: a redirect hop is not seen by the request guard (Playwright's route
        handler sees only the first URL of a chain), so the page itself is what is verified."""
        return guard.on_hosts(getattr(page, "url", None), self.apply_hosts)

    async def is_closed(self, page: Any) -> bool:
        if self.closed_selectors and await any_visible(page, self.closed_selectors):
            return True
        if self.closed_text is None:
            return False
        try:
            return bool(self.closed_text.search(await page.inner_text("body")))
        except Exception:  # noqa: BLE001 - no body yet
            return False

    async def captcha_visible(self, page: Any) -> bool:
        return await any_visible(page, self.captcha_selectors, min_size=30)

    async def validation_visible(self, page: Any) -> bool:
        return await any_visible(page, self.validation_selectors)

    async def confirmation(self, page: Any) -> Optional[str]:
        """The confirmation's text when the page shows one (URL and text
        criteria, R67), else None."""
        parts = urlsplit(page.url or "")
        if (parts.hostname or "").lower() not in self.apply_hosts:
            return None
        if self.confirmation_path is not None and not self.confirmation_path.search(parts.path):
            return None
        for selector in self.confirmation_selectors:
            try:
                locator = page.locator(selector).first
                if await locator.count() and await locator.is_visible():
                    text = re.sub(r"\s+", " ", await locator.inner_text()).strip()
                    if self.confirmation_text.search(text):
                        return text
            except Exception:  # noqa: BLE001 - navigating
                continue
        return None

    async def confirmation_hinted(self, page: Any) -> bool:
        """Whether a hint selector's visible text reads like a confirmation."""
        for selector in self.confirmation_hint_selectors:
            try:
                locator = page.locator(selector).first
                if await locator.count() and await locator.is_visible():
                    if self.confirmation_text.search(re.sub(r"\s+", " ", await locator.inner_text())):
                        return True
            except Exception:  # noqa: BLE001 - navigating
                continue
        return False

    def is_submit(self, method: str, host: str, path: str) -> bool:
        """Whether this allowed request is the vendor's submit (R67)."""
        for rule in self.submit_requests:
            hosts = rule.hosts if rule.hosts is not None else self.apply_hosts
            if method == rule.method and host in hosts and rule.path.search(path):
                return True
        return False

    def submit_count(self, browser_job: Any) -> Optional[int]:
        """How many of the vendor's submit requests the guard has let out since
        the first call, or None when this job cannot count them. Monotonic, so
        later traffic cannot make a sent application read as not sent."""
        watch = getattr(browser_job, "watch_requests", None)
        if watch is None:
            return None
        return watch(("submit", self.vendor), self.is_submit)

    # --- the run ------------------------------------------------------------------------

    async def _ready(self, page: Any) -> bool:
        """Whether the form rendered. A closed-posting marker ends the wait
        too, so a closed posting does not cost the whole timeout."""
        wanted = ", ".join((self.ready_selector, *self.closed_selectors))
        try:
            await page.wait_for_selector(wanted, state="attached", timeout=self.ready_timeout_ms)
        except Exception:  # noqa: BLE001 - not there: closed, changed or a wall
            return False
        return await page.locator(self.ready_selector).count() > 0

    async def run(self, ctx: RunContext) -> Outcome:
        page = ctx.page
        try:
            response = await page.goto(self.form_url(ctx.apply_url), wait_until="domcontentloaded")
        except Exception:
            # A redirect to an undeclared host closes the page under the navigation (BrowserJob.on_request).
            if getattr(ctx.browser_job, "navigation_limit_hit", False):
                return Retry("navigation_blocked")
            raise
        status = getattr(response, "status", None)
        if status in (404, 410):
            return Manual("posting_closed")
        if isinstance(status, int) and status >= 500:
            return Retry("page_timeout")
        if getattr(ctx.browser_job, "navigation_limit_hit", False):
            return Retry("navigation_blocked")
        ready = await self._ready(page)
        if await self.is_closed(page):
            return Manual("posting_closed")
        if await self.captcha_visible(page):
            return Manual("captcha_present")
        if not ready:
            return Manual("form_changed")

        try:
            fields = await enumerate_fields(page, self.scan)
        except FormTooLarge:
            return Manual("form_changed")
        if not any(f.kind != "file" for f in fields):
            return Manual("form_changed")
        profile = await ctx.profile_fields()
        plan = await plan_fill(fields, profile, ctx.resolve_fields, self.identity_names)
        if plan.questions:
            return NeedsInput(plan.questions[:RESOLVE_BATCH])
        if plan.unfillable:
            return Manual("form_changed")

        document = checked_document(await ctx.document())
        if not self.on_apply_host(page):
            return Manual("form_changed")
        await apply_fill(page, plan.fills)
        if plan.resume is not None:
            await upload_document(page, plan.resume, document)
        if await self.captcha_visible(page):
            return Manual("captcha_present")
        button = await _first_visible(page, self.submit_selectors)
        if button is None or not self.on_apply_host(page):
            return Manual("form_changed")

        proof = {
            "method": "auto", "adapter": self.vendor, "resume_sha256": document.sha256,
            "form_schema_sha256": form_schema_sha256(fields), "answers_count": plan.answers_count,
        }
        before = self.submit_count(ctx.browser_job)
        await ctx.prepare_click()
        proof["clicked_at"] = _now_iso()
        await button.click()
        return await self.outcome(ctx, before, proof)

    async def outcome(self, ctx: RunContext, before: Optional[int], proof: dict[str, Any]) -> Outcome:
        """R67: confirmation -> `Submitted`; a code field -> the code; no
        submit request and the form refusing -> `Manual('form_validation')`;
        a request but no confirmation -> `Uncertain`.

        'Not submitted' is only said after the page's egress is frozen and the
        request log is read once more (`_refused`): the page may still have been
        about to send, and the user is about to be told to finish by hand."""
        page = ctx.page
        loop = asyncio.get_running_loop()
        started = loop.time()
        deadline = started + self.confirmation_wait_seconds
        code_entered = False
        confirmation_seen = False

        def sent() -> Optional[bool]:
            count = self.submit_count(ctx.browser_job)
            return None if count is None or before is None else count > before

        while True:
            text = await self.confirmation(page)
            if text is not None:
                # A confirmation counts only once the submit request is in the
                # log, for the adapters whose page text alone can mislead.
                if not self.confirmation_needs_request or sent() is True:
                    return self.submitted(page, text, proof)
                confirmation_seen = True
            elif not confirmation_seen and await self.confirmation_hinted(page):
                confirmation_seen = True
            if not code_entered:
                code_field = await _first_visible(page, self.code_selectors)
                if code_field is not None:
                    entered = await self.enter_code(ctx, code_field)
                    if not entered:
                        return Uncertain("verification_timeout")
                    code_entered = True
                    deadline = loop.time() + self.confirmation_wait_seconds
                    continue
            if sent() is False and not confirmation_seen:
                if await self.captcha_visible(page):
                    return self._refused(ctx, sent, "captcha_present")
                if loop.time() - started >= VALIDATION_GRACE_SECONDS and await self.validation_visible(page):
                    return self._refused(ctx, sent, "form_validation")
            if loop.time() >= deadline:
                break
            await asyncio.sleep(POLL_SECONDS)
        if confirmation_seen:
            return Uncertain()
        # The network log is ground truth: nothing sent is not submitted.
        if sent() is False:
            return self._refused(ctx, sent, "form_validation")
        return Uncertain()

    @staticmethod
    def _refused(ctx: RunContext, sent: Callable[[], Optional[bool]], reason: str) -> Outcome:
        """`Manual(reason)` for a page that has not sent the application: freeze
        its egress first, then read the log again. A request that left in the
        meantime makes it `Uncertain` instead, so the user is never told to
        submit what is already on its way."""
        freeze = getattr(ctx.browser_job, "freeze", None)
        if freeze is not None:
            freeze()
        return Uncertain() if sent() is not False else Manual(reason)

    async def enter_code(self, ctx: RunContext, code_field: Any) -> bool:
        """Poll the broker for the mailed code up to `code_wait_seconds`, then
        enter and send it. False when none came."""
        loop = asyncio.get_running_loop()
        deadline = loop.time() + max(1, ctx.code_wait_seconds)
        origin = (urlsplit(ctx.apply_url).hostname or "").lower() or None
        while True:
            reply = await ctx.mail_code("otp", origin)
            if (reply or {}).get("found") and isinstance(reply.get("value"), str):
                await code_field.fill(reply["value"])
                button = await _first_visible(ctx.page, self.code_submit_selectors)
                if button is not None:
                    await button.click()
                else:
                    await code_field.press("Enter")
                return True
            if loop.time() + self.code_poll_seconds > deadline:
                return False
            await asyncio.sleep(self.code_poll_seconds)

    def submitted(self, page: Any, text: str, proof: dict[str, Any]) -> Submitted:
        parts = urlsplit(page.url or "")
        return Submitted({
            **proof,
            "final_url_host": (parts.hostname or "").lower(),
            "final_url_path": parts.path[:500],
            "confirmation_sha256": hashlib.sha256(text.encode("utf-8")).hexdigest(),
        })
