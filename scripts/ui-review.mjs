// UI review sweep: full-page screenshots plus layout heuristics for every page
// and SPA section at four widths. Dev-only tooling, not part of the build.
//
//   python3 scripts/serve.py 8080 &
//   node scripts/ui-review.mjs [baseUrl]      # default http://127.0.0.1:8080
//
// Writes ui-review/<page>-<width>.png and ui-review/report.json (gitignored).
// Requests to any origin other than the base are aborted, so a missing API or
// blocked egress shows up as the page's own error state, never a hang.
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";

// Playwright is not a project dependency; CommonJS resolution finds a global
// install through NODE_PATH, which an ESM `import` would not.
const { chromium } = createRequire(import.meta.url)("playwright");

const BASE = process.argv[2] || "http://127.0.0.1:8080";
const OUT = new URL("../ui-review/", import.meta.url);
const WIDTHS = [375, 768, 1024, 1440];

const SPA_SECTIONS = ["home", "about", "resume", "hobbies", "apps", "activity", "contact", "ai"];
const STANDALONE = [
  "arcade",
  "cron",
  "crypto",
  "diff",
  "json",
  "privacy",
  "admin",
  "hunter",
  "quant",
  "ucl",
  "worldcup",
];
const PAGES = [
  ...SPA_SECTIONS.map((s) => ({ name: `spa-${s}`, path: `/#${s}` })),
  ...STANDALONE.map((p) => ({ name: p, path: `/${p}.html` })),
];

/** Runs in the page: collects layout findings for the current viewport. */
function auditLayout() {
  const vw = document.documentElement.clientWidth;
  const out = { hScroll: null, offscreen: [], clipped: [], overlaps: [] };
  const se = document.scrollingElement;
  if (se.scrollWidth > se.clientWidth + 1) {
    out.hScroll = { scrollWidth: se.scrollWidth, clientWidth: se.clientWidth };
  }

  const describe = (el) => {
    let s = el.tagName.toLowerCase();
    if (el.id) s += `#${el.id}`;
    const cls = typeof el.className === "string" ? el.className.trim().split(/\s+/).slice(0, 3) : [];
    if (cls.length && cls[0]) s += `.${cls.join(".")}`;
    const text = (el.innerText || el.getAttribute("aria-label") || "").trim().replace(/\s+/g, " ");
    return text ? `${s} "${text.slice(0, 40)}"` : s;
  };

  const isVisible = (el) => {
    const cs = getComputedStyle(el);
    if (cs.display === "none" || cs.visibility === "hidden" || Number(cs.opacity) === 0) return false;
    const r = el.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  // An element is only "past the edge" if no ancestor clips it first.
  const clippedByAncestor = (el) => {
    for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
      const cs = getComputedStyle(p);
      if (/(hidden|clip|auto|scroll)/.test(cs.overflowX)) return true;
      if (cs.position === "fixed") return false;
    }
    return false;
  };

  const all = [...document.body.querySelectorAll("*")].filter(
    (el) => !["SCRIPT", "STYLE", "NOSCRIPT", "svg", "path", "BR"].includes(el.tagName) && isVisible(el),
  );

  for (const el of all) {
    const r = el.getBoundingClientRect();
    if ((r.right > vw + 1 || r.left < -1) && !clippedByAncestor(el)) {
      const parent = el.parentElement;
      const pr = parent?.getBoundingClientRect();
      // Report the outermost offender only.
      if (!pr || (pr.right <= vw + 1 && pr.left >= -1)) {
        out.offscreen.push({ el: describe(el), left: Math.round(r.left), right: Math.round(r.right), vw });
      }
    }
  }

  // Text clipped by its own box: overflow that is hidden and not scrollable.
  const textEls = all.filter((el) =>
    [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim().length > 1),
  );
  for (const el of textEls) {
    const cs = getComputedStyle(el);
    const hidesX = /(hidden|clip)/.test(cs.overflowX);
    const hidesY = /(hidden|clip)/.test(cs.overflowY);
    const xClip = hidesX && el.scrollWidth > el.clientWidth + 1;
    const yClip = hidesY && el.scrollHeight > el.clientHeight + 2;
    if (xClip || yClip) {
      out.clipped.push({
        el: describe(el),
        axis: xClip ? "x" : "y",
        ellipsis: cs.textOverflow === "ellipsis" || cs.webkitLineClamp !== "none",
        scroll: xClip ? el.scrollWidth : el.scrollHeight,
        client: xClip ? el.clientWidth : el.clientHeight,
      });
    }
  }

  // Overlapping text: pairs of text-bearing leaves whose text ranges intersect.
  const rects = [];
  for (const el of textEls) {
    const range = document.createRange();
    range.selectNodeContents(el);
    const r = range.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) continue;
    const cs = getComputedStyle(el);
    if (cs.position === "fixed" || cs.position === "sticky") continue;
    rects.push({ el, r });
    if (rects.length > 1500) break;
  }
  for (let i = 0; i < rects.length; i++) {
    for (let j = i + 1; j < rects.length; j++) {
      const a = rects[i];
      const b = rects[j];
      if (a.el.contains(b.el) || b.el.contains(a.el)) continue;
      const ix = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
      const iy = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
      if (ix > 4 && iy > 4) {
        out.overlaps.push({ a: describe(a.el), b: describe(b.el), ix: Math.round(ix), iy: Math.round(iy) });
        if (out.overlaps.length > 40) return out;
      }
    }
  }
  return out;
}

/** Scrolls the whole page so scroll-triggered reveals and lazy images settle. */
async function settle(page) {
  await page.evaluate(async () => {
    const step = window.innerHeight * 0.8;
    for (let y = 0; y < document.scrollingElement.scrollHeight; y += step) {
      window.scrollTo(0, y);
      await new Promise((r) => setTimeout(r, 120));
    }
    window.scrollTo(0, 0);
  });
  await page.waitForTimeout(600);
}

async function main() {
  await mkdir(OUT, { recursive: true });
  const origin = new URL(BASE).origin;
  const browser = await chromium.launch();
  const report = [];

  for (const width of WIDTHS) {
    const context = await browser.newContext({
      viewport: { width, height: 900 },
      serviceWorkers: "block",
    });
    await context.route("**/*", (route) =>
      new URL(route.request().url()).origin === origin ? route.continue() : route.abort(),
    );
    for (const { name, path } of PAGES) {
      const page = await context.newPage();
      const consoleErrors = [];
      const blocked = new Set();
      page.on("console", (m) => {
        if (m.type() === "error") consoleErrors.push(m.text().slice(0, 300));
      });
      page.on("pageerror", (e) => consoleErrors.push(`pageerror: ${e.message.slice(0, 300)}`));
      page.on("requestfailed", (r) => blocked.add(new URL(r.url()).origin));
      try {
        await page.goto(BASE + path, { waitUntil: "load", timeout: 30000 });
        await page.waitForTimeout(1200);
        await settle(page);
        const layout = await page.evaluate(auditLayout);
        await page.screenshot({ path: new URL(`${name}-${width}.png`, OUT).pathname, fullPage: true });
        report.push({ page: name, width, ...layout, consoleErrors, blockedOrigins: [...blocked] });
        const flags = [
          layout.hScroll && `hScroll ${layout.hScroll.scrollWidth}>${layout.hScroll.clientWidth}`,
          layout.offscreen.length && `offscreen ${layout.offscreen.length}`,
          layout.clipped.length && `clipped ${layout.clipped.length}`,
          layout.overlaps.length && `overlaps ${layout.overlaps.length}`,
          consoleErrors.length && `console ${consoleErrors.length}`,
        ].filter(Boolean);
        console.log(`${name.padEnd(14)} ${String(width).padEnd(5)} ${flags.join(", ") || "ok"}`);
      } catch (err) {
        report.push({ page: name, width, fatal: err.message });
        console.log(`${name.padEnd(14)} ${width} FAILED ${err.message}`);
      }
      await page.close();
    }
    await context.close();
  }
  await browser.close();
  await writeFile(new URL("report.json", OUT), JSON.stringify(report, null, 2));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
