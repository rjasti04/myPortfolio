#!/usr/bin/env node
/**
 * Captures every Admin tab in light and dark mode at phone (375 px) and desktop (1280 px)
 * widths against the built app (`dist/`) with mocked API responses, and verifies visual
 * invariants on every view:
 *   - zero console/page errors or failed asset loads
 *   - zero injected `<style>` elements (CSP compliance)
 *   - zero horizontal page overflow (`scrollX === 0`)
 *   - self-hosted IBM Plex web fonts loaded
 *   - zero serious/critical WCAG 2.2 AA axe violations
 *
 * Run `npm run build` first. No request leaves this machine.
 *
 *   node scripts/visual-capture.mjs [tab ...]
 */
import { existsSync } from "node:fs";
import { mkdir, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import AxeBuilder from "@axe-core/playwright";
import { chromium } from "@playwright/test";

const APP = fileURLToPath(new URL("..", import.meta.url));
const DIST = join(APP, "dist");
const OUT = join(APP, "test-results", "visual");

const API = "https://rjasti.com/api";
const LOCAL_API = "http://localhost:8000/health";
const EXPECTED_CONSOLE = [LOCAL_API, "Local API health check"];

const SCREENS = {
  desktop: { width: 1280, height: 800, isMobile: false, hasTouch: false },
  phone: { width: 375, height: 812, isMobile: true, hasTouch: true },
};

const TABS = [
  { name: "overview", path: "", heading: "Overview" },
  { name: "visitors", path: "visitors", heading: "Visitors" },
  { name: "users", path: "users", heading: "Users" },
  { name: "inbox", path: "inbox", heading: "Inbox" },
  { name: "theme", path: "theme", heading: "Theme" },
  { name: "logs", path: "logs", heading: "Logs" },
];

const MIME = {
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
};

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, content-type",
  "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE",
};

const daysAgoIso = (days) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
const minutesAgo = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();

function fakeToken(sub) {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "none", typ: "JWT" })}.${encode({ sub, exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;
}

/** Realistic stand-in answers so every panel, chart, table, and status badge renders richly. */
function fixtures() {
  const dailyCounts = [18, 26, 22, 31, 45, 38, 29, 34, 52, 61, 48, 43, 57, 64];
  return {
    "/auth/me": {
      id: "44444444-4444-4444-8444-444444444440",
      email: "owner@example.com",
      username: "owner",
      role: "admin",
      is_totp_enabled: true,
      permissions: ["owner_analytics", "client_errors", "visitor_ips", "hunter", "quant"],
    },
    "/auth/logout": {},
    "/admin/analytics/overview": {
      window_days: 30,
      sessions: 412,
      distinct_ips: 286,
      active_sessions: 4,
      devices: [
        { device: "desktop", count: 274 },
        { device: "mobile", count: 118 },
        { device: "tablet", count: 20 },
      ],
      event_types: [
        { type: "page_view", count: 1420 },
        { type: "section_view", count: 685 },
        { type: "project_click", count: 214 },
        { type: "chat_message", count: 96 },
        { type: "resume_download", count: 48 },
      ],
      daily_events: dailyCounts.map((count, index) => ({
        day: daysAgoIso(dailyCounts.length - 1 - index),
        count,
      })),
      previous: { sessions: 358, distinct_ips: 264, events: 2190 },
    },
    "/admin/analytics/funnel": {
      window_days: 30,
      total_hits: 1420,
      steps: [
        { path: "/", hits: 612, sessions: 380, share: 0.92 },
        { path: "/#projects", hits: 348, sessions: 245, share: 0.59 },
        { path: "/#resume", hits: 246, sessions: 172, share: 0.42 },
        { path: "/#contact", hits: 118, sessions: 86, share: 0.21 },
      ],
      transitions: [
        { from: "/", to: "/#projects", weight: 210 },
        { from: "/#projects", to: "/#resume", weight: 124 },
        { from: "/#resume", to: "/#contact", weight: 62 },
      ],
    },
    "/admin/analytics/locations": {
      window_days: 30,
      total_visitors: 286,
      located_visitors: 241,
      locations: [
        {
          city: "Charlotte",
          region: "North Carolina",
          country: "United States",
          country_code: "US",
          visitors: 78,
          sessions: 112,
        },
        {
          city: "San Francisco",
          region: "California",
          country: "United States",
          country_code: "US",
          visitors: 54,
          sessions: 81,
        },
        {
          city: "London",
          region: "England",
          country: "United Kingdom",
          country_code: "GB",
          visitors: 39,
          sessions: 51,
        },
        { city: "Toronto", region: "Ontario", country: "Canada", country_code: "CA", visitors: 28, sessions: 36 },
      ],
    },
    "/admin/analytics/llm": {
      window_days: 30,
      turns: 142,
      input_tokens: 94200,
      output_tokens: 31840,
      cache_read_tokens: 18400,
      cache_creation_tokens: 4200,
      cache_hits: 98,
      cache_hit_rate: 0.69,
      mean_latency_ms: 742.6,
      by_model: [
        {
          model_id: "us.anthropic.claude-sonnet-4-20250514-v1:0",
          turns: 108,
          input_tokens: 74200,
          output_tokens: 24800,
        },
        {
          model_id: "us.anthropic.claude-haiku-4-5-20251001-v1:0",
          turns: 34,
          input_tokens: 20000,
          output_tokens: 7040,
        },
      ],
    },
    "/admin/analytics/errors": {
      total: 11,
      groups: [
        {
          name: "TypeError",
          message: "Cannot read properties of null (reading 'getBoundingClientRect')",
          path: "/#projects",
          count: 8,
          sessions: 4,
          last_seen: minutesAgo(14),
          stack_head:
            "TypeError: Cannot read properties of null\n    at measureCard (main.js:412:18)\n    at onResize (main.js:440:9)",
        },
        {
          name: "NetworkError",
          message: "Failed to fetch /api/chat/summarize",
          path: "/#ai",
          count: 3,
          sessions: 2,
          last_seen: minutesAgo(95),
          stack_head: "",
        },
      ],
    },
    "/admin/analytics/ip-activity": {
      window_days: 30,
      total_events: 1420,
      total_ips: 4,
      offset: 0,
      limit: 25,
      sort: "last_seen",
      items: [
        {
          ip_address: "203.0.113.8",
          first_seen_at: minutesAgo(60 * 24 * 4),
          last_seen_at: minutesAgo(2),
          is_new: false,
          sessions: 6,
          live: true,
          devices: [
            { device: "desktop", count: 4 },
            { device: "mobile", count: 2 },
          ],
          events: 48,
          share: 0.14,
          sign_ins: 1,
          last_sign_in_at: minutesAgo(45),
          is_loopback: false,
          location: { city: "Charlotte", region: "North Carolina", country: "United States", country_code: "US" },
        },
        {
          ip_address: "198.51.100.42",
          first_seen_at: minutesAgo(40),
          last_seen_at: minutesAgo(18),
          is_new: true,
          sessions: 1,
          live: false,
          devices: [{ device: "mobile", count: 1 }],
          events: 14,
          share: 0.04,
          sign_ins: 0,
          last_sign_in_at: null,
          is_loopback: false,
          location: { city: "San Francisco", region: "California", country: "United States", country_code: "US" },
        },
        {
          ip_address: "192.0.2.19",
          first_seen_at: minutesAgo(60 * 24 * 12),
          last_seen_at: minutesAgo(60 * 6),
          is_new: false,
          sessions: 3,
          live: false,
          devices: [{ device: "desktop", count: 3 }],
          events: 29,
          share: 0.09,
          sign_ins: 0,
          last_sign_in_at: null,
          is_loopback: false,
          location: { city: "London", region: "England", country: "United Kingdom", country_code: "GB" },
        },
        {
          ip_address: "127.0.0.1",
          first_seen_at: minutesAgo(60 * 24 * 2),
          last_seen_at: minutesAgo(60 * 10),
          is_new: false,
          sessions: 2,
          live: false,
          devices: [{ device: "desktop", count: 2 }],
          events: 9,
          share: 0.03,
          sign_ins: 0,
          last_sign_in_at: null,
          is_loopback: true,
          location: null,
        },
      ],
    },
    "/admin/users": {
      total: 5,
      offset: 0,
      limit: 50,
      items: [
        {
          id: "44444444-4444-4444-8444-444444444440",
          email: "owner@example.com",
          username: "owner",
          created_at: "2025-06-01T00:00:00Z",
          last_login: minutesAgo(12),
          email_verified_at: "2025-06-01T00:00:00Z",
          is_active: true,
          deleted_at: null,
          role: "admin",
          status: "active",
          is_totp_enabled: true,
          locked_until: null,
          live_sessions: 3,
          superuser_granted_at: null,
          permissions: ["owner_analytics", "client_errors", "visitor_ips", "hunter", "quant"],
        },
        {
          id: "44444444-4444-4444-8444-444444444444",
          email: "su@example.com",
          username: "su",
          created_at: "2026-08-15T00:00:00Z",
          last_login: minutesAgo(60 * 4),
          email_verified_at: "2026-08-15T00:00:00Z",
          is_active: true,
          deleted_at: null,
          role: "superuser",
          status: "active",
          is_totp_enabled: true,
          locked_until: null,
          live_sessions: 1,
          superuser_granted_at: "2026-09-02T00:00:00Z",
          permissions: ["owner_analytics", "visitor_ips", "hunter"],
        },
        {
          id: "44444444-4444-4444-8444-444444444441",
          email: "delegate@example.com",
          username: "delegate",
          created_at: "2026-09-01T00:00:00Z",
          last_login: minutesAgo(60 * 26),
          email_verified_at: "2026-09-01T00:00:00Z",
          is_active: true,
          deleted_at: null,
          role: "user",
          status: "active",
          is_totp_enabled: false,
          locked_until: null,
          live_sessions: 2,
          superuser_granted_at: null,
          permissions: [],
        },
        {
          id: "44444444-4444-4444-8444-444444444442",
          email: "new@example.com",
          username: null,
          created_at: "2026-12-10T00:00:00Z",
          last_login: null,
          email_verified_at: null,
          is_active: true,
          deleted_at: null,
          role: "user",
          status: "unverified",
          is_totp_enabled: false,
          locked_until: null,
          live_sessions: 0,
          superuser_granted_at: null,
          permissions: [],
        },
        {
          id: "44444444-4444-4444-8444-444444444443",
          email: "gone@example.com",
          username: "gone",
          created_at: "2026-04-01T00:00:00Z",
          last_login: "2026-08-19T00:00:00Z",
          email_verified_at: "2026-04-01T00:00:00Z",
          is_active: false,
          deleted_at: "2026-09-20T00:00:00Z",
          role: "user",
          status: "deleted",
          is_totp_enabled: false,
          locked_until: null,
          live_sessions: 0,
          superuser_granted_at: null,
          permissions: [],
        },
      ],
    },
    "/admin/contact": {
      total: 3,
      items: [
        {
          id: "55555555-5555-4555-8555-555555555551",
          name: "Ada Example",
          email: "ada@example.com",
          message:
            "Hello, I saw your portfolio and would like to talk about a staff engineering role on our platform team next month.",
          status: "sent",
          created_at: minutesAgo(90),
          delivered_at: minutesAgo(89),
          archived_at: null,
        },
        {
          id: "55555555-5555-4555-8555-555555555552",
          name: "Grace Example",
          email: "grace@example.com",
          message:
            "Quick question about the architecture notes on the Quant paper-trading worker and your FastAPI async setup.",
          status: "pending",
          created_at: minutesAgo(60 * 5),
          delivered_at: null,
          archived_at: null,
        },
        {
          id: "55555555-5555-4555-8555-555555555553",
          name: "Linus Example",
          email: "linus@example.com",
          message: "Following up on our earlier email thread — let me know when you are free for a 20-minute chat.",
          status: "failed",
          created_at: minutesAgo(60 * 24 * 3),
          delivered_at: null,
          archived_at: null,
        },
      ],
    },
    "/theme": {
      mode: "light",
      primary: "#0ea5e9",
      secondary: "#a855f7",
      accent: "#f59e0b",
      updated_at: "2026-12-20T10:00:00Z",
    },
    "/admin/theme/presets": {
      limit: 24,
      items: [
        {
          id: "66666666-6666-4666-8666-666666666660",
          name: "Ocean",
          mode: "light",
          primary: "#0ea5e9",
          secondary: "#a855f7",
          accent: "#f59e0b",
          created_at: "2026-12-01T10:00:00Z",
          updated_at: "2026-12-01T10:00:00Z",
        },
        {
          id: "66666666-6666-4666-8666-666666666661",
          name: "Ember",
          mode: "dark",
          primary: "#c02645",
          secondary: "#36c987",
          accent: "#9442d7",
          created_at: "2026-12-01T10:00:00Z",
          updated_at: "2026-12-01T10:00:00Z",
        },
        {
          id: "66666666-6666-4666-8666-666666666662",
          name: "Moss",
          mode: null,
          primary: "#2f855a",
          secondary: "#319795",
          accent: "#d69e2e",
          created_at: "2026-12-01T10:00:00Z",
          updated_at: "2026-12-01T10:00:00Z",
        },
      ],
    },
    "/admin/logs": {
      status: "connected",
      detail: null,
      key: "logs:list",
      total_buffered: 480,
      scanned: 100,
      oldest_scanned_at: minutesAgo(14),
      has_more: true,
      next_cursor: "400.4123456789abcdef",
      gap: false,
      summary: [
        { service: "fastapi", warnings: 0, errors: 1 },
        { service: "httpd", warnings: 1, errors: 0 },
      ],
      summary_scanned: 100,
      logs: [
        {
          id: "0123456789abcdef",
          timestamp: minutesAgo(1),
          service: "fastapi",
          level: "INFO",
          message: "GET /api/admin/analytics/overview 200 (42 ms)",
          host: "web-1",
          request_id: "req-9c12ab44-8e21",
          raw: { status: 200, duration_ms: 42 },
        },
        {
          id: "1123456789abcdef",
          timestamp: minutesAgo(4),
          service: "fastapi",
          level: "ERROR",
          message: "Bedrock invoke timeout after 15.0 s on /api/chat",
          host: "web-1",
          request_id: "req-7f3a9c2e-41b8",
          raw: { logger: "server.routes.chat", status: 504, model: "claude-sonnet-4" },
        },
        {
          id: "2123456789abcdef",
          timestamp: minutesAgo(6),
          service: "httpd",
          level: "WARNING",
          message: "Slow upstream response: 2.4 s for /admin/",
          host: "web-1",
          request_id: null,
          raw: null,
        },
        {
          id: "3123456789abcdef",
          timestamp: minutesAgo(9),
          service: "worker",
          level: "INFO",
          message: "Completed scheduled heartbeat & retention check",
          host: "worker-1",
          request_id: null,
          raw: { purged_rows: 14 },
        },
        {
          id: "4123456789abcdef",
          timestamp: minutesAgo(14),
          service: "httpd",
          level: "INFO",
          message: "GET /index.html 200",
          host: "web-1",
          request_id: null,
          raw: null,
        },
      ],
    },
  };
}

/** Serves the built `/admin/` app from `dist/` with SPA fallback. */
async function serveDist() {
  if (!existsSync(join(DIST, "index.html"))) {
    throw new Error("apps/admin/dist/index.html is missing. Run `npm --prefix apps/admin run build` first.");
  }
  const server = createServer(async (request, response) => {
    const { pathname } = new URL(request.url ?? "/", "http://localhost");
    const rel = pathname.startsWith("/admin/") ? pathname.slice("/admin/".length) : "";
    const candidate = join(DIST, normalize(rel || "index.html"));
    const target =
      candidate.startsWith(DIST) && existsSync(candidate) && extname(candidate) ? candidate : join(DIST, "index.html");
    try {
      const body = await readFile(target);
      response.setHeader("Content-Type", MIME[extname(target)] ?? "application/octet-stream");
      response.end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((resolve) => server.listen(0, "localhost", resolve));
  const { port } = server.address();
  return { server, baseUrl: `http://localhost:${port}/admin/` };
}

const requested = process.argv.slice(2);
const tabs = requested.length ? TABS.filter(({ name }) => requested.includes(name)) : TABS;
if (!tabs.length) {
  console.error(`Unknown tab(s): ${requested.join(", ")}. Valid: ${TABS.map(({ name }) => name).join(", ")}`);
  process.exit(1);
}

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });

const { server, baseUrl } = await serveDist();
const answers = fixtures();
const token = fakeToken(answers["/auth/me"].id);

const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
  args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost"],
});

const failures = [];
let captured = 0;

try {
  for (const [screen, opts] of Object.entries(SCREENS)) {
    for (const theme of ["light", "dark"]) {
      const context = await browser.newContext({
        viewport: { width: opts.width, height: opts.height },
        isMobile: opts.isMobile,
        hasTouch: opts.hasTouch,
        reducedMotion: "reduce",
        colorScheme: theme,
        serviceWorkers: "block",
      });

      // Refuse every host outside our local static server and the mocked API.
      await context.route(
        (url) => url.protocol.startsWith("http") && !url.href.startsWith(API) && !url.href.startsWith(baseUrl),
        (route) => route.abort(),
      );
      await context.route(
        (url) => url.href.startsWith(API),
        async (route) => {
          const request = route.request();
          const path = new URL(request.url()).pathname.slice("/api".length);
          if (request.method() === "OPTIONS") {
            await route.fulfill({ status: 204, headers: CORS });
            return;
          }
          if (request.method() === "GET" && Object.hasOwn(answers, path)) {
            await route.fulfill({ status: 200, headers: CORS, json: answers[path] });
            return;
          }
          await route.fulfill({ status: 404, headers: CORS, json: { detail: `Unmocked ${path}` } });
        },
      );

      await context.addInitScript(
        ({ accessToken, chosenTheme }) => {
          localStorage.setItem("rj_access_token", accessToken);
          localStorage.setItem("rj_refresh_token", "refresh");
          localStorage.setItem("theme", chosenTheme);
        },
        { accessToken: token, chosenTheme: theme },
      );

      const page = await context.newPage();
      const problems = [];
      page.on("console", (message) => {
        const isExpected = EXPECTED_CONSOLE.some((text) => message.text().includes(text));
        if (["error", "warning"].includes(message.type()) && !isExpected) problems.push(message.text());
      });
      page.on("pageerror", (error) => problems.push(error.message));
      page.on("requestfailed", (request) => {
        if (request.url() !== LOCAL_API) problems.push(`failed: ${request.url()} (${request.failure()?.errorText})`);
      });

      for (const tab of tabs) {
        problems.length = 0;
        const label = `${tab.name}-${screen}-${theme}`;
        await page.goto(`${baseUrl}${tab.path}`, { waitUntil: "networkidle" });
        await page.getByRole("heading", { level: 1, name: tab.heading }).waitFor({ state: "visible" });
        await page
          .getByText("Loading…")
          .waitFor({ state: "detached" })
          .catch(() => {});
        await page.evaluate(async () => {
          await document.fonts.ready;
          await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        });

        const checks = await page.evaluate(() => {
          window.scrollTo(9999, 0);
          const overflowX = window.scrollX;
          window.scrollTo(0, 0);
          const styles = document.querySelectorAll("style").length;
          const loadedFonts = [...document.fonts]
            .filter((font) => font.status === "loaded")
            .map((font) => font.family.replace(/^["']|["']$/g, ""));
          return {
            theme: document.documentElement.getAttribute("data-theme"),
            overflowX,
            styles,
            loadedFonts: [...new Set(loadedFonts)],
          };
        });

        const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
        const serious = axe.violations
          .filter(({ impact }) => impact === "serious" || impact === "critical")
          .map(({ id, nodes }) => `${id} (${nodes.map(({ target }) => target.join(" ")).join("; ")})`);

        const outFile = join(OUT, `${label}.png`);
        if (opts.isMobile) {
          await page.evaluate(() => {
            const nav = document.querySelector('nav[aria-label="Admin sections"]');
            if (nav instanceof HTMLElement) nav.style.position = "static";
          });
        }
        await page.screenshot({ path: outFile, fullPage: true, animations: "disabled", caret: "hide" });
        if (opts.isMobile) {
          await page.evaluate(() => {
            const nav = document.querySelector('nav[aria-label="Admin sections"]');
            if (nav instanceof HTMLElement) nav.style.position = "";
          });
        }
        captured += 1;

        const viewErrors = [];
        if (checks.theme !== theme) viewErrors.push(`theme=${checks.theme} (expected ${theme})`);
        if (checks.overflowX > 0) viewErrors.push(`horizontal overflow ${checks.overflowX}px`);
        if (checks.styles > 0) viewErrors.push(`${checks.styles} <style> element(s)`);
        if (!checks.loadedFonts.includes("IBM Plex Sans")) {
          viewErrors.push(`IBM Plex Sans not loaded (${checks.loadedFonts.join(", ") || "none"})`);
        }
        if (serious.length) viewErrors.push(`axe: ${serious.join(" | ")}`);
        if (problems.length) viewErrors.push(`console/net: ${problems.join(" | ")}`);

        if (viewErrors.length) {
          failures.push(`${label}: ${viewErrors.join("; ")}`);
          console.log(`FAIL  ${label.padEnd(28)} ${viewErrors.join("; ")}`);
        } else {
          console.log(`ok    ${label.padEnd(28)} fonts=[${checks.loadedFonts.join(", ")}]`);
        }
      }

      await context.close();
    }
  }
} finally {
  await browser.close();
  server.close();
}

console.log(`\nCaptured ${captured} screenshots in ${OUT}`);
if (failures.length) {
  console.error(`\n${failures.length} visual check(s) failed.`);
  process.exit(1);
}
