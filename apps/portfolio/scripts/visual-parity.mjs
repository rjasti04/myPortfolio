#!/usr/bin/env node
/**
 * Compares the built app with the live page, pixel by pixel: every section, both
 * themes, a desktop and a phone width. Prints the share of pixels that differ
 * and saves both pictures and the difference for each view over the limit.
 *
 * Run `npm run build` first. It reads frontend/ as it is, and refuses every
 * request to anywhere else, so both pages show what a visitor sees with the
 * backend down.
 *
 *   node scripts/visual-parity.mjs [--limit 0.5] [section ...]
 */
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { chromium } from "@playwright/test";

const APP = fileURLToPath(new URL("..", import.meta.url));
const OUT = join(APP, "test-results", "visual");
const SECTIONS = ["home", "about", "resume", "hobbies", "apps", "activity", "ai", "contact"];
const SCREENS = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } };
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
const sections = positionals.length ? positionals : SECTIONS;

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

/** One settled, still picture of a section. */
async function picture(context, url, section) {
  const page = await context.newPage();
  await page.goto(`${url}#${section}`, { waitUntil: "networkidle" });
  await page.evaluate(async () => {
    const images = [...document.images].filter((image) => image.offsetParent);
    for (const image of images) image.loading = "eager";
    await Promise.all([document.fonts.ready, ...images.map((image) => image.decode().catch(() => {}))]);
    for (const animation of document.getAnimations()) {
      if (animation.effect?.getComputedTiming().iterations === Infinity) animation.cancel();
      else animation.finish();
    }
  });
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
      for (const section of sections) {
        const pictures = [];
        for (const { url } of [live, built]) pictures.push(await picture(context, url, section));
        const { percent, heights, difference } = await canvas.evaluate(
          compare,
          pictures.map((image) => image.toString("base64")),
        );
        results.push({ section, screen, theme, percent, heights });
        if (percent <= limit) continue;
        const name = join(OUT, `${section}-${screen}-${theme}`);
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

results.sort((a, b) => sections.indexOf(a.section) - sections.indexOf(b.section) || b.percent - a.percent);
for (const { section, screen, theme, percent, heights } of results) {
  const sizes = heights[0] === heights[1] ? "" : `  height ${heights.join(" -> ")}`;
  console.log(
    `${percent <= limit ? "ok  " : "DIFF"} ${section.padEnd(9)}${screen.padEnd(8)}${theme.padEnd(6)}${percent.toFixed(2).padStart(6)}%${sizes}`,
  );
}
const over = results.filter(({ percent }) => percent > limit).length;
console.log(`\n${results.length - over} of ${results.length} views within ${limit}%.`);
if (over) {
  console.log(`Pictures: ${OUT}`);
  process.exitCode = 1;
}
