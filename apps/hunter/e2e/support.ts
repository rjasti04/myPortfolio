import AxeBuilder from "@axe-core/playwright";
import { test as base, expect, type Page, type Request, type Route } from "@playwright/test";
import {
  aiKey,
  aiKeys,
  applications,
  automationStatus,
  CLAIMS,
  detail,
  discoveryStatus,
  DOCUMENTS,
  experiment,
  followUp,
  MAIL,
  MAIL_MESSAGES,
  manyJobs,
  metrics,
  NOW,
  outreach,
  portalAccounts,
  profile,
  question,
  report,
  search,
  SEARCHES,
  searchDiscovery,
  setup,
  sponsors,
  sponsorStatus,
  storedAnswer,
  suggestion,
  tailored,
  tokenFor,
  user,
  watchingSearch,
} from "../tests/stand-in";

/** The saved searches: Resumes' experiment draws from the first, by its id and name. */
const [NAMED] = SEARCHES.items as [(typeof SEARCHES.items)[0]];
export const SAVED_SEARCHES = { items: [search({ id: NAMED.id, name: NAMED.name }), watchingSearch()] };

/** Profile's regions ask for these: a key question of each kind, a sealed one, and one of the rest. */
export const CATALOG = {
  version: "2026-10",
  count: 4,
  regions: ["US"],
  questions: [
    question({
      key: "work_auth_us",
      typical_phrasings: ["Are you legally authorized to work in the United States?"],
      answer_type: "boolean",
      options: ["Yes", "No"],
      core: true,
    }),
    question({
      key: "protected_veteran_status",
      category: "eeo_self_id",
      typical_phrasings: ["Veteran Status"],
      answer_type: "single_select",
      sensitivity: "special_category",
      default_mode: "decline",
      options: ["I am not a protected veteran", "I don't wish to answer"],
      core: true,
    }),
    question({
      key: "desired_employment_type",
      category: "logistics_availability",
      typical_phrasings: ["What type of employment are you seeking?"],
      answer_type: "multi_select",
      options: ["Full-time", "Part-time", "Contract", "Internship"],
    }),
    question({
      key: "skills_list",
      category: "experience_skills",
      typical_phrasings: ["Skills"],
      answer_type: "multi_select",
    }),
  ],
};

/** The page's own policy stops its look for an API on this machine, so it settles on production's. */
export const API = "https://rjasti.com/api";
const LOCAL_API = "http://localhost:8000/health";
const EXPECTED = [LOCAL_API, "Local API health check"];

/** An API answer, which comes from another origin here, after what a browser asks first. */
export async function answer(route: Route, json: unknown, status = 200): Promise<void> {
  const isPreflight = route.request().method() === "OPTIONS";
  const headers = {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Headers": "authorization, content-type",
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE",
    "Access-Control-Expose-Headers": "Content-Disposition, X-Hunter-Truncated",
  };
  await route.fulfill(isPreflight ? { status: 204, headers } : { status, headers, json });
}

/** Answers one path. Returns the requests as they come in. */
export async function serve(page: Page, path: string, json: unknown, status = 200): Promise<Request[]> {
  const requests: Request[] = [];
  await page.route(`${API}${path}`, async (route) => {
    if (route.request().method() !== "OPTIONS") requests.push(route.request());
    await answer(route, json, status);
  });
  return requests;
}

/**
 * Every page here is cut off from the network, so that a test never reaches production.
 * Somebody who may use Hunter is logged in, and the API answers with made-up jobs. A test
 * that needs another answer routes it itself; a later route is asked first.
 */
export const test = base.extend<{ problems: string[] }>({
  context: async ({ context, baseURL }, provide) => {
    await context.route(
      (url) => url.protocol.startsWith("http") && !(baseURL && url.href.startsWith(baseURL)),
      (route) => route.abort(),
    );
    const answers: Record<string, unknown> = {
      "/auth/me": user(),
      "/hunter/applications": applications(manyJobs()),
      "/hunter/suggestions": { items: [suggestion()] },
      "/hunter/follow-ups": { items: [followUp()] },
      "/hunter/setup": setup(),
      "/hunter/documents": DOCUMENTS,
      // "Staff Data Engineer", the fourth in the list, waits for a review.
      "/hunter/applications/job-4": detail("ready_for_review", {
        package: tailored({ unverified_claims: CLAIMS }),
        outreach_drafts: outreach(),
      }),
      "/hunter/sponsors/lookup?application_id=job-4": sponsors(),
      "/hunter/experiments": { items: [experiment({ verdict: "leader", leader_document_id: "resume-1" })] },
      "/hunter/searches": SAVED_SEARCHES,
      "/hunter/sponsors/status": sponsorStatus({ data_loaded: false }),
      "/hunter/metrics?days=30": metrics(),
      "/hunter/insights/retargeting": report(),
      "/hunter/profile": profile(),
      "/hunter/automation/status": automationStatus({ worker_enabled: false, worker_online: false }),
      "/hunter/discovery/status": discoveryStatus({
        items: [searchDiscovery({ search_id: NAMED.id, name: NAMED.name, last_error: "board_http_error" })],
      }),
      "/hunter/mail": MAIL.none,
      "/hunter/mail/messages": MAIL_MESSAGES,
      "/hunter/vault/accounts": portalAccounts(),
      "/hunter/ai-keys": aiKeys({ keys: [aiKey(), aiKey({ id: "k2", label: "Lab", last_error: "ai_key_refused" })] }),
      "/hunter/catalog?regions=US": CATALOG,
      "/hunter/answers": {
        items: [
          storedAnswer({ question_key: "work_auth_us", value: "Yes" }),
          storedAnswer({ question_key: "protected_veteran_status", value: "I am not a protected veteran" }),
        ],
      },
    };
    for (const [path, json] of Object.entries(answers)) {
      await context.route(`${API}${path}`, (route) => answer(route, json));
    }
    await context.addInitScript((token) => {
      // Once a tab, so that a test can log out.
      if (sessionStorage.getItem("has-session")) return;
      sessionStorage.setItem("has-session", "yes");
      localStorage.setItem("rj_access_token", token);
      localStorage.setItem("rj_refresh_token", "refresh");
    }, tokenFor(user().id));
    await provide(context);
  },
  page: async ({ page }, provide) => {
    // Ages and "in the last 7 days" count from now.
    await page.clock.setFixedTime(NOW);
    await provide(page);
  },
  /** What the browser complained about: errors, warnings, failed files. */
  problems: async ({ page }, provide) => {
    const problems: string[] = [];
    page.on("console", (message) => {
      const isExpected = EXPECTED.some((text) => message.text().includes(text));
      if (["error", "warning"].includes(message.type()) && !isExpected) problems.push(message.text());
    });
    page.on("pageerror", (error) => problems.push(error.message));
    page.on("requestfailed", (request) => {
      if (request.url() !== LOCAL_API) problems.push(`failed: ${request.url()} (${request.failure()?.errorText})`);
    });
    await provide(problems);
  },
});

/**
 * The rules that the page breaks, with the elements that do. The window is as tall as the
 * page for it: what a fixed bar happens to cover is otherwise taken for too small to press.
 */
export async function accessibilityProblems(page: Page): Promise<string[]> {
  const size = page.viewportSize();
  const height = await page.evaluate(() => document.documentElement.scrollHeight);
  if (size) await page.setViewportSize({ ...size, height: Math.max(size.height, height) });
  const { violations } = await new AxeBuilder({ page })
    .withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"])
    .analyze();
  if (size) await page.setViewportSize(size);
  return violations
    .filter(({ impact }) => impact === "serious" || impact === "critical")
    .map(({ id, nodes }) => `${id}: ${nodes.map(({ target }) => target).join(", ")}`);
}

export { expect, type Page };
