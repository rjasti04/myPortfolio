#!/usr/bin/env node
/**
 * Compares the built app with the live page, pixel by pixel: every section, both
 * themes, a desktop and a phone width. Prints the share of pixels that differ
 * and saves both pictures and the difference for each view over the limit.
 *
 * A difference with a known cause is in KNOWN. Its number is printed all the same.
 * It passes only if the pictures match once that cause is taken out of both pages.
 *
 * Run `npm run build` first. It reads frontend/ as it is, and lets no request leave
 * this machine, so both pages show what a visitor sees with the backend down. Three
 * more views have stand-in data: the report, a visit and a chat.
 *
 *   node scripts/visual-parity.mjs [--limit 0.5] [view ...]
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "@playwright/test";
import { NOW, VIEWS } from "./visual-parity-views.mjs";

const APP = fileURLToPath(new URL("..", import.meta.url));
const OUT = join(APP, "test-results", "visual");
const SCREENS = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } };
const KNOWN = [
  {
    view: "about",
    screen: "phone",
    cause: "the live carousel grows by itself",
    without: ".skills-grid { height: 400px !important; min-height: 0 !important }",
  },
  {
    // Seen only where the cards are drawn without scrolling to them, as in a picture of
    // the whole page or a very tall window. Reveals start later in the app, so the
    // browser smooths the edges of the cards and their text from another position.
    view: "about",
    screen: "desktop",
    cause: "edges are smoothed differently, as the cards are revealed later",
    without: ".skill-group { will-change: auto !important }",
  },
];
const TYPES = {
  ".css": "text/css",
  ".html": "text/html",
  ".js": "text/javascript",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".woff2": "font/woff2",
};

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: { limit: { type: "string", default: "0.5" } },
});
const limit = Number(values.limit);
const views = positionals.length ? VIEWS.filter(({ name }) => positionals.includes(name)) : VIEWS;

async function serve(folder) {
  const server = createServer(async (request, response) => {
    const { pathname } = new URL(request.url, "http://localhost");
    const file = join(folder, normalize(pathname === "/" ? "/index.html" : pathname));
    try {
      const body = await readFile(file);
      response.setHeader("Content-Type", TYPES[extname(file)] ?? "application/octet-stream");
      response.end(body);
    } catch {
      response.writeHead(404).end();
    }
  });
  await new Promise((resolve) => server.listen(0, "localhost", resolve));
  return { server, url: `http://localhost:${server.address().port}/` };
}

/** Answers the page's requests to the API, wherever it looks for one, with the view's data. */
async function answer(route, answers, origin) {
  const request = route.request();
  const { pathname } = new URL(request.url());
  const headers = {
    "Access-Control-Allow-Origin": origin,
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Allow-Headers": request.headers()["access-control-request-headers"] ?? "",
    "Access-Control-Allow-Methods": "GET, POST, PUT, PATCH, DELETE",
  };
  if (request.method() === "OPTIONS") return route.fulfill({ status: 204, headers });
  const end = Object.keys(answers).find((path) => pathname.endsWith(path));
  if (request.method() !== "GET" || !end) return route.abort();
  return route.fulfill({ headers, json: answers[end] });
}

/** One settled, still picture of a view. */
async function picture(context, url, view, css = "") {
  const page = await context.newPage();
  if (view.ready) await page.clock.setFixedTime(NOW);
  if (view.answers) {
    await page.route(
      ({ href }) => href.startsWith("http") && !href.startsWith(url),
      (route) => answer(route, view.answers, new URL(url).origin),
    );
  }
  await page.addInitScript(({ session = {}, local = {} }) => {
    for (const [key, value] of Object.entries(session)) sessionStorage.setItem(key, value);
    for (const [key, value] of Object.entries(local)) localStorage.setItem(key, value);
  }, view);
  // Taking the picture resizes the window, and the live page's carousel grows with
  // every resize. This has to listen before the page does to keep that from it.
  await page.addInitScript(() => {
    window.addEventListener("resize", (event) => {
      if ("still" in document.documentElement.dataset) event.stopImmediatePropagation();
    });
  });
  await page.goto(`${url}#${view.section}`, { waitUntil: "networkidle" });
  if (view.press) await page.click(view.press);
  if (view.ready) await page.locator(view.ready).first().waitFor();
  if (view.press) await page.mouse.move(0, 0);
  await page.evaluate(async (css) => {
    const images = [...document.images].filter((image) => image.offsetParent);
    for (const image of images) image.loading = "eager";
    await Promise.all([document.fonts.ready, ...images.map((image) => image.decode().catch(() => {}))]);
    for (const animation of document.getAnimations()) {
      if (animation.effect?.getComputedTiming().iterations === Infinity) animation.cancel();
      else animation.finish();
    }
    document.documentElement.dataset.still = "";
    const sheet = new CSSStyleSheet();
    sheet.replaceSync(css);
    document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    // Going to a section scrolls it a few pixels, which moves the header in the picture.
    window.scrollTo({ top: 0, behavior: "instant" });
    await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  }, css);
  const image = await page.screenshot({ fullPage: true, animations: "disabled", caret: "hide" });
  await page.close();
  return image;
}

/** Decodes and compares in the browser, which saves a PNG dependency. */
function compare([live, built]) {
  const load = async (data) => {
    const image = new Image();
    image.src = `data:image/png;base64,${data}`;
    await image.decode();
    return image;
  };
  return Promise.all([load(live), load(built)]).then((images) => {
    const width = Math.max(...images.map((image) => image.width));
    const height = Math.max(...images.map((image) => image.height));
    const canvas = Object.assign(document.createElement("canvas"), { width, height });
    const context = canvas.getContext("2d", { willReadFrequently: true });
    const [a, b] = images.map((image) => {
      context.clearRect(0, 0, width, height);
      context.drawImage(image, 0, 0);
      return context.getImageData(0, 0, width, height);
    });
    let changed = 0;
    for (let i = 0; i < a.data.length; i += 4) {
      const difference = Math.max(
        ...[0, 1, 2, 3].map((channel) => Math.abs(a.data[i + channel] - b.data[i + channel])),
      );
      const differs = difference > 16;
      if (differs) changed += 1;
      a.data.set(differs ? [255, 0, 80, 255] : [a.data[i], a.data[i + 1], a.data[i + 2], 60], i);
    }
    context.putImageData(a, 0, 0);
    return {
      percent: (changed / (width * height)) * 100,
      heights: images.map((image) => image.height),
      difference: canvas.toDataURL("image/png").split(",")[1],
    };
  });
}

await rm(OUT, { recursive: true, force: true });
await mkdir(OUT, { recursive: true });
const live = await serve(join(APP, "..", "..", "frontend"));
const built = await serve(join(APP, "dist"));
const browser = await chromium.launch({
  executablePath: process.env.CHROMIUM_PATH,
  args: ["--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE localhost"],
});
const results = [];

await Promise.all(
  Object.entries(SCREENS).flatMap(([screen, viewport]) =>
    ["light", "dark"].map(async (theme) => {
      const context = await browser.newContext({
        viewport,
        reducedMotion: "reduce",
        colorScheme: theme,
        serviceWorkers: "block",
      });
      // Nothing may leave this machine. With no API on port 8000 both pages fall
      // back to production, and would send it analytics events.
      await context.route(
        ({ href, protocol }) =>
          protocol.startsWith("http") && ![live, built].some((server) => href.startsWith(server.url)),
        (route) => route.abort(),
      );
      const canvas = await browser.newPage();
      for (const view of views) {
        const look = async (css) => {
          const pictures = [];
          for (const { url } of [live, built]) pictures.push(await picture(context, url, view, css));
          const images = pictures.map((image) => image.toString("base64"));
          return { pictures, ...(await canvas.evaluate(compare, images)) };
        };
        const { pictures, percent, heights, difference } = await look();
        const known = KNOWN.find((entry) => entry.view === view.name && entry.screen === screen);
        const rest = known && percent > limit ? (await look(known.without)).percent : percent;
        results.push({ view: view.name, screen, theme, percent, heights, rest, cause: known?.cause });
        if (percent <= limit) continue;
        const name = join(OUT, `${view.name}-${screen}-${theme}`);
        await writeFile(`${name}-live.png`, pictures[0]);
        await writeFile(`${name}-app.png`, pictures[1]);
        await writeFile(`${name}-difference.png`, Buffer.from(difference, "base64"));
      }
      await context.close();
    }),
  ),
);
await browser.close();
live.server.close();
built.server.close();

const order = views.map(({ name }) => name);
results.sort((a, b) => order.indexOf(a.view) - order.indexOf(b.view) || b.percent - a.percent);
for (const { view, screen, theme, percent, heights, rest, cause } of results) {
  const state = percent <= limit ? "ok   " : rest <= limit ? "KNOWN" : "DIFF ";
  const sizes = heights[0] === heights[1] ? "" : `  height ${heights.join(" -> ")}`;
  const why = percent > limit && cause ? `  ${rest.toFixed(2)}% without: ${cause}` : "";
  console.log(
    `${state} ${view.padEnd(9)}${screen.padEnd(8)}${theme.padEnd(6)}${percent.toFixed(2).padStart(6)}%${sizes}${why}`,
  );
}
const matching = results.filter(({ percent }) => percent <= limit).length;
const failed = results.filter(({ rest }) => rest > limit).length;
const known = results.length - matching - failed;
console.log(
  `\n${matching} of ${results.length} views within ${limit}%, ${known} with a known cause, ${failed} unexplained.`,
);
if (matching < results.length) console.log(`Pictures: ${OUT}`);
if (failed) process.exitCode = 1;
