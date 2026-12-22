import { before, after, beforeEach } from "node:test";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

/* Shared setup for the per-area Hunter test files (hunter-*.test.js): the
   jsdom page, a routed fetch stub and the fixtures more than one area uses.
   Not named *.test.js, so `npm test` never runs it on its own. Each test
   file runs in its own process, so the state below is per file. */

// setImmediate, not setTimeout: the vault case mocks setTimeout.
export const settle = async () => {
  for (let i = 0; i < 8; i += 1) await new Promise((resolve) => setImmediate(resolve));
};

/* Live bindings: importers see the values `useHunterDom()` assigns. */
export let dom;
export let calls;
let routes;

export const ok = (body) => ({
  ok: true,
  status: 200,
  json: async () => body,
  text: async () => String(body),
  blob: async () => new Blob([String(body)]),
});
export const fail = (code, detail) => ({
  ok: false,
  status: code,
  json: async () => (detail === undefined ? {} : { detail }),
});
export const bodyOf = (call) => (typeof call.init.body === "string" ? JSON.parse(call.init.body) : call.init.body);
export const find = (method, path) => calls.filter((call) => call.method === method && call.url.pathname === path);

/** routes: { 'GET /api/hunter/profile': (call) => response | [responses...] } */
export function route(key, handler) {
  routes[key] = handler;
}

export function container() {
  const node = document.createElement("div");
  document.body.appendChild(node);
  return node;
}

export function click(node) {
  node.dispatchEvent(new dom.window.MouseEvent("click", { bubbles: true }));
}

export function submit(form) {
  form.dispatchEvent(new dom.window.Event("submit", { bubbles: true, cancelable: true }));
}

export const byText = (root, selector, text) =>
  [...root.querySelectorAll(selector)].find((node) => node.textContent.trim().includes(text));

const GLOBALS = [
  "window",
  "document",
  "localStorage",
  "sessionStorage",
  "getComputedStyle",
  "requestAnimationFrame",
  "Element",
  "AbortController",
  "Event",
  "fetch",
];

/** Registers the before/after/beforeEach hooks that load hunter.html into
 *  jsdom and route fetch. Call once, at the top of a test file. */
export function useHunterDom() {
  before(() => {
    const html = readFileSync(new URL("../hunter.html", import.meta.url), "utf8");
    dom = new JSDOM(html, { url: "https://rjasti.com/hunter.html", pretendToBeVisual: true });
    global.window = dom.window;
    global.document = dom.window.document;
    global.localStorage = dom.window.localStorage;
    global.sessionStorage = dom.window.sessionStorage;
    global.getComputedStyle = dom.window.getComputedStyle.bind(dom.window);
    global.requestAnimationFrame = dom.window.requestAnimationFrame.bind(dom.window);
    global.Element = dom.window.Element;
    global.AbortController = dom.window.AbortController;
    global.Event = dom.window.Event;
    dom.window.matchMedia = () => ({ matches: false, addEventListener() {}, removeEventListener() {} });
    // js/modal.js calls it when the confirm dialog releases its scroll lock.
    dom.window.scrollTo = () => {};
    calls = [];
    routes = {};
    global.fetch = async (url, init = {}) => {
      const parsed = new URL(String(url));
      const call = { url: parsed, method: init.method || "GET", init };
      calls.push(call);
      const handler = routes[`${call.method} ${parsed.pathname}`];
      if (!handler) return fail(404);
      const answer = typeof handler === "function" ? handler(call) : handler;
      return Array.isArray(answer) ? answer.shift() : answer;
    };
  });

  after(() => {
    dom.window.close();
    for (const name of GLOBALS) delete global[name];
  });

  beforeEach(() => {
    calls.length = 0;
    routes = {};
    localStorage.clear();
    localStorage.setItem("rj_access_token", "staff-token");
    dom.window.history.replaceState(null, "", "/hunter.html");
  });
}

export const PROFILE = {
  legal_first_name: "Rajeev",
  legal_middle_name: null,
  legal_last_name: "Jasti",
  preferred_name: null,
  contact_email: "owner@example.com",
  phone_e164: null,
  city: null,
  region: null,
  postal_code: null,
  country: "US",
  links: [],
  current_employer: null,
  current_title: null,
  apply_mode: "copilot",
  auto_min_fit_score: 80,
  default_rewrite_level: 1,
  cover_letter_mode: "when_required",
  pace_max_per_day: 5,
  pace_min_interval_minutes: 60,
  pace_active_start_min: 540,
  pace_active_end_min: 1080,
  pace_timezone: "America/New_York",
  pace_active_days: 31,
  per_company_cap_30d: 2,
  max_open_per_company: 3,
  max_ready_backlog: 10,
  ai_daily_budget_usd: "5.00",
  ai_daily_budget_ceiling_usd: "5.00",
  ghost_after_days: 21,
  regions: ["US"],
  skills_inventory: [],
  use_plus_alias: false,
  job_checking_enabled: true,
  paused_at: null,
  paused_reason: null,
  jobs_per_day_searches: 10,
  jobs_per_day_alerts: 10,
  auto_enrich_enabled: false,
  enrich_batch_size: 20,
  enrich_retry_minutes: 60,
  parse_max_tokens: null,
  tailor_max_tokens: null,
  available_modes: ["copilot", "review_each", "review_documents", "paused"],
};

export const DETAIL = () => ({
  application: {
    id: "app1",
    posting_id: "p1",
    status: "ready_for_review",
    status_changed_at: null,
    block_reason: null,
    target: "greenhouse",
    title: "Staff Data Engineer",
    company: "Acme",
    company_key: "acme",
    apply_url: "javascript:alert(1)",
    fit_score: 88,
    rewrite_level: 3,
    apply_mode_at_decision: null,
    submitted_at: null,
    ghosted: false,
    version: 3,
  },
  posting: {
    id: "p1",
    canonical_key: "gh:acme:1",
    target: "greenhouse",
    source: "paste",
    source_kind: null,
    title: "Staff Data Engineer",
    company: "Acme",
    locations: [],
    workplace_type: null,
    employment_type: null,
    salary_min: null,
    salary_max: null,
    salary_currency: null,
    shared_url: null,
    canonical_url: null,
    apply_url: "javascript:alert(1)",
    resolution_state: "resolved",
    jd_source: "api",
    has_jd: true,
    fit_score: 88,
    fit_detail: null,
    first_seen_at: null,
  },
  notes: null,
  approved_at: null,
  submitted_document_id: null,
  package: {
    document_id: "doc9",
    filename: "tailored.pdf",
    sha256: "f".repeat(64),
    rewrite_level: 3,
    package_sha256: "a".repeat(64),
    diff: [
      {
        section: "Experience",
        bullet_id: "b1",
        kind: "kept",
        text: "Built pipelines",
        master_text: null,
        sources: [],
        flags: [],
      },
      {
        section: "Experience",
        bullet_id: "b2",
        kind: "reworded",
        text: "Led Kafka migration",
        master_text: "Worked on Kafka",
        sources: [],
        flags: [],
      },
      {
        section: "Skills",
        bullet_id: null,
        kind: "added",
        text: "Flink",
        master_text: null,
        sources: [],
        flags: ["inferred"],
      },
      { section: "Skills", bullet_id: null, kind: "removed", text: "Perl", master_text: null, sources: [], flags: [] },
    ],
    unverified_claims: [
      { id: "c1", bullet_id: "b2", text: "Led Kafka migration", reason: "leadership_not_in_master" },
      { id: "c2", bullet_id: null, text: "Flink", reason: "skill_not_in_master" },
    ],
    verification: {},
  },
  answers_plan: [
    {
      question_key: "work_auth_us",
      question_text: "Authorised to work in the US?",
      source: "saved",
      answer_mode: "saved",
      sensitivity: "normal",
      value: true,
      masked: false,
      required: true,
    },
    {
      question_key: "why_us",
      question_text: "Why us?",
      source: "ai_draft",
      answer_mode: "saved",
      sensitivity: "normal",
      value: "Because data.",
      masked: false,
      required: false,
    },
    {
      question_key: "eeo_disability",
      question_text: "Disability status",
      source: "saved",
      answer_mode: "saved",
      sensitivity: "special",
      value: null,
      masked: true,
      required: false,
    },
  ],
  events: [],
  allowed_actions: ["tailor", "approve", "skip"],
});
