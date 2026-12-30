/**
 * Guards the caching contract between the build, .htaccess and the service
 * worker. These three have to agree on one thing: a URL may be served
 * `immutable` only if its filename carries a content hash.
 *
 * Nothing here mocks the build - each case runs `scripts/build.mjs` for real
 * and inspects `dist/`, because every bug this file exists to catch was a
 * mismatch between what the build emitted and what something else assumed it
 * had emitted.
 *
 * It also guards the size budget, for the same reason: the budget is only worth
 * having if breaching it actually stops the build, and that is a property of
 * the build script rather than of any number written down beside it.
 */
import { describe, it, before } from "node:test";
import assert from "node:assert";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync, readdirSync, statSync } from "node:fs";
import { basename, dirname, extname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
const DIST = join(ROOT, "dist");
/** The apps rebuilt in React, which the release stages beside dist/ (ADR-041). */
const SHELF = join(ROOT, "apps/shelf");

/** Extensions .htaccess is willing to mark immutable, and that the build hashes. */
const HASHED_EXTENSIONS = new Set([".png", ".jpg", ".jpeg", ".webp", ".ico", ".svg", ".pdf"]);

/* The un-hashed copies the build ships on purpose (scripts/build.mjs,
   isStableAlias). Restated rather than imported: the test is the contract,
   and a pattern widened in the build by accident should fail here. */
const isStableAlias = (rel) =>
  rel === "rjasti_resume.pdf" || rel === "favicon.ico" || /^[\w-]+-preview\.png$/.test(rel);

const build = () =>
  execFileSync("node", [join(ROOT, "scripts/build.mjs")], {
    cwd: ROOT,
    stdio: "pipe",
  });

function walk(dir, base = dir) {
  const out = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walk(full, base));
    else out.push(relative(base, full).replace(/\\/g, "/"));
  }
  return out;
}

const readSw = () => {
  const text = readFileSync(join(DIST, "sw.js"), "utf8");
  return {
    cacheName: text.match(/const CACHE_NAME = '([^']*)';/)[1],
    precache: JSON.parse(text.match(/const PRECACHE_URLS = (\[[\s\S]*?\]);/)[1]),
  };
};

describe("build: caching contract", () => {
  let files;
  let sw;

  before(() => {
    build();
    files = walk(DIST);
    sw = readSw();
  });

  describe("service worker precache", () => {
    // The worker adds precache entries individually under Promise.allSettled so
    // that one 404 cannot fail the whole install. That also means a 404 reports
    // nothing at all - the shell silently loses a file. This is the only place
    // it gets caught.
    it("every precache URL resolves to a shipped file", () => {
      for (const url of sw.precache) {
        const target = url === "/" ? "index.html" : url.slice(1);
        assert.ok(existsSync(join(DIST, target)), `precache URL ${url} has no file in dist/ (expected ${target})`);
      }
    });

    // .claude/specs/2026-12-29-critical-path-diet.md R1. The list is built from
    // the entry's static imports, so a static import of any of these, however
    // indirect, puts it back in every first load and fails here.
    it("holds none of the account code, the vendored scripts or the stylesheets fetched on demand", () => {
      const lazy = ["auth-ui.js", "auth.js", "confirm-dialog.js", "chat.js", "activity.js", "app-activity.js"];
      const held = sw.precache
        .filter((url) => url.endsWith(".js") && existsSync(join(DIST, `${url}.map`)))
        .flatMap((url) => JSON.parse(readFileSync(join(DIST, `${url}.map`), "utf8")).sources.map((s) => basename(s)));
      assert.ok(held.includes("auth-loader.js"), "the source maps name the modules in the shell");
      assert.deepEqual(
        held.filter((name) => lazy.includes(name)),
        [],
      );
      assert.deepEqual(
        sw.precache.filter((url) => /auth-modal|activity-|chat-|vendor\/|purify|marked/.test(url)),
        [],
      );
    });

    it("precaches the hashed LCP image, not a bare filename", () => {
      const lcp = sw.precache.filter((u) => u.includes("profile-cutout-back-380"));
      assert.strictEqual(lcp.length, 1, "expected exactly one profile-cutout-back-380 precache entry");
      assert.match(lcp[0], /^\/profile-cutout-back-380-[A-Za-z0-9_-]{8}\.webp$/);
    });

    // The precached width and the preloaded width have to be the same file:
    // they are two halves of one optimisation, and they drifted apart once
    // already - the build precached the 160w headshot while index.html
    // preloaded the 360w one, so the shell warmed a file the page never asked
    // for and the LCP image was fetched cold on every first paint.
    //
    // Asserted against `href` rather than the whole tag: the preload also
    // carries an `imagesrcset` naming every width, so a substring match over
    // the tag passes no matter which one `href` points at - which is exactly
    // the drift this case exists to catch.
    it("precaches the width index.html preloads", () => {
      const html = readFileSync(join(DIST, "index.html"), "utf8");
      const preload = html.match(/<link rel="preload"[^>]*as="image"[^>]*>/);
      assert.ok(preload, "expected an image preload in dist/index.html");
      const href = preload[0].match(/\shref="([^"]+)"/);
      assert.ok(href, "image preload has no href");
      const lcp = sw.precache.find((u) => u.includes("profile-cutout-back-380"));
      assert.strictEqual(`/${href[1]}`, lcp, `preload href ${href[1]} is not the precached ${lcp}`);
    });
  });

  describe(".htaccess immutable rule", () => {
    // Read the live pattern rather than restating it, so the test tracks the
    // rule the deploy actually ships.
    const immutablePattern = () => {
      const htaccess = readFileSync(join(DIST, ".htaccess"), "utf8");
      const match = htaccess.match(
        /<FilesMatch "([^"]+)">\s*Header set Cache-Control "public, max-age=31536000, immutable"/,
      );
      assert.ok(match, ".htaccess has no immutable FilesMatch rule");
      return new RegExp(match[1]);
    };

    it("only matches filenames carrying a content hash", () => {
      const immutable = immutablePattern();
      for (const name of ["manifest.json", "robots.txt", "sitemap.xml", "sw.js", "purify.min.js"]) {
        assert.ok(!immutable.test(name), `${name} is not content-hashed but would be served immutable for a year`);
      }
    });

    // Every image and PDF has a hashed copy that pages point at. An un-hashed
    // one ships only for the stable aliases, and .htaccess gives those the
    // one-hour must-revalidate rule, never a year of immutable.
    it("every shipped image and PDF is hashed, apart from the stable aliases", () => {
      const immutable = immutablePattern();
      for (const rel of files) {
        if (!HASHED_EXTENSIONS.has(extname(rel))) continue;
        if (isStableAlias(rel)) {
          assert.ok(!immutable.test(basename(rel)), `${rel} is an alias and must not be immutable`);
          continue;
        }
        assert.ok(
          immutable.test(basename(rel)),
          `${rel} ships un-hashed at a stable URL - its bytes can change under a cached copy`,
        );
      }
    });
  });

  /* A recruiter's bookmark to the résumé, the favicon browsers request
     unprompted, and the sitemap's image URLs all name un-hashed paths the
     build cannot rewrite. Shipped only under hashed names, every one of them
     404'd in production. */
  describe("stable public URLs", () => {
    for (const rel of ["rjasti_resume.pdf", "favicon.ico"]) {
      it(`ships /${rel} at its stable URL`, () => {
        assert.ok(existsSync(join(DIST, rel)), `dist/${rel} is missing - its public URL 404s`);
      });
    }

    it("serves every alias with the same bytes as its hashed copy", () => {
      const aliases = files.filter(isStableAlias);
      assert.ok(aliases.length >= 3, `expected the résumé, the favicon and the preview cards, got ${aliases}`);
      for (const alias of aliases) {
        const ext = extname(alias);
        const stem = alias.slice(0, -ext.length);
        const hashed = files.filter((f) => new RegExp(`^${stem}-[A-Za-z0-9_-]{8}\\${ext}$`).test(f));
        assert.equal(hashed.length, 1, `${alias} has no single hashed copy (${hashed})`);
        assert.ok(
          readFileSync(join(DIST, alias)).equals(readFileSync(join(DIST, hashed[0]))),
          `${alias} and ${hashed[0]} differ - the two URLs would serve different files`,
        );
      }
    });

    it("every image the sitemap lists is a shipped file", () => {
      const sitemap = readFileSync(join(DIST, "sitemap.xml"), "utf8");
      const images = [...sitemap.matchAll(/<image:loc>([^<]+)<\/image:loc>/g)].map((m) => m[1]);
      assert.ok(images.length > 0, "sitemap.xml lists no images");
      for (const url of images) {
        const rel = new URL(url).pathname.slice(1);
        assert.ok(existsSync(join(DIST, rel)), `sitemap image ${url} has no file in dist/ - it 404s`);
      }
    });

    it("every page the sitemap lists is a shipped page", () => {
      const sitemap = readFileSync(join(DIST, "sitemap.xml"), "utf8");
      const pages = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
      assert.ok(pages.length > 0, "sitemap.xml lists no pages");
      for (const url of pages) {
        const path = new URL(url).pathname.slice(1);
        const rel = path === "" ? "index.html" : `${path}.html`;
        const isShipped = existsSync(join(DIST, rel)) || existsSync(join(SHELF, rel));
        assert.ok(isShipped, `sitemap page ${url} has no ${rel} in dist/, and apps/shelf/ does not build it`);
      }
    });
  });

  // R19 (.claude/specs/2026-12-30-apps-shelf-react.md): a redesigned app is built
  // from apps/shelf/ (ADR-041), and the release refuses a file both builds hold.
  describe("the redesigned apps", () => {
    it("are not built here, and what they link to is", () => {
      const pages = readdirSync(SHELF).filter((name) => name.endsWith(".html"));
      assert.deepEqual(
        pages.sort(),
        ["arcade.html", "cron.html", "crypto.html", "diff.html", "json.html", "ucl.html", "worldcup.html"],
        "an app was added or lost: the deploy's list of required pages names the same seven",
      );
      for (const page of pages) {
        const name = page.replace(/\.html$/, "");
        const left = files.filter((rel) => rel === page || new RegExp(`(^|/)${name}-[\\w-]{8}\\.(js|css)$`).test(rel));
        assert.deepEqual(left, [], `${name} is still built from frontend/`);
        // The tab icon and the social card, at the addresses the page names.
        const html = readFileSync(join(SHELF, page), "utf8");
        for (const rel of ["favicon.ico", `${name}-preview.png`]) {
          assert.ok(html.includes(`/${rel}"`), `${page} does not name ${rel}`);
          assert.ok(existsSync(join(DIST, rel)), `${page} names ${rel}, which is not in dist/`);
        }
      }
    });

    it("are linked from the Apps page", () => {
      const html = readFileSync(join(DIST, "index.html"), "utf8");
      for (const page of readdirSync(SHELF).filter((name) => name.endsWith(".html"))) {
        assert.ok(html.includes(`href="/${page.replace(/\.html$/, "")}"`), `no tile opens ${page}`);
      }
    });
  });

  // R8 (.claude/specs/2026-12-24-integration.md): the old Admin page is gone.
  // The React Admin is built from apps/admin/, apart from this build. What
  // stays is admin.css and the modules the SPA's App activity tab imports.
  describe("admin", () => {
    const REMOVED_MODULES = [
      "admin.js",
      "admin-inbox.js",
      "admin-logs.js",
      "admin-theme.js",
      "admin-theme-library.js",
      "admin-users.js",
      "admin-visitors.js",
    ];

    it("emits no old admin.html, no admin entry and no code from the old page's modules", () => {
      assert.equal(existsSync(join(DIST, "admin.html")), false, "the old dist/admin.html must not ship");
      const assets = readdirSync(join(DIST, "assets"));
      // admin.css's build is the one admin-* asset left.
      assert.deepEqual(
        assets.filter((name) => /^admin-/.test(name) && !/^admin-[A-Za-z0-9_-]{8}\.css(\.map)?$/.test(name)),
        [],
        "the SPA build must not emit an admin-* entry",
      );
      // Every bundle's source map names the modules it holds, so a removed
      // module that crept back through an import shows up here.
      const maps = assets.filter((name) => name.endsWith(".js.map"));
      assert.ok(maps.length > 0, "no JavaScript source maps under dist/assets");
      for (const name of maps) {
        const { sources } = JSON.parse(readFileSync(join(DIST, "assets", name), "utf8"));
        for (const source of sources) {
          assert.ok(!REMOVED_MODULES.includes(basename(source)), `${name} bundles ${source}`);
        }
      }
    });

    it("keeps the App activity report's modules and its styles out of the render-blocking stylesheet", () => {
      const sources = readdirSync(join(DIST, "assets"))
        .filter((name) => name.endsWith(".js.map"))
        .flatMap((name) =>
          JSON.parse(readFileSync(join(DIST, "assets", name), "utf8")).sources.map((s) => basename(s)),
        );
      for (const kept of ["admin-overview.js", "admin-ui.js", "date-range-picker.js"]) {
        assert.ok(sources.includes(kept), `${kept} no longer ships: App activity imports it`);
      }
      const styles = readdirSync(join(DIST, "assets")).find((name) => /^styles-.*\.css$/.test(name));
      assert.doesNotMatch(readFileSync(join(DIST, "assets", styles), "utf8"), /\.admin-|\.act-owner/);
    });

    it("links the SPA to admin.css's build, disabled until App activity opens", () => {
      // `disabled` is what keeps it off the SPA's first paint: without it every
      // visitor downloads the admin report's styles before seeing anything.
      const html = readFileSync(join(DIST, "index.html"), "utf8");
      const link = html.match(/<link rel="stylesheet" href="(assets\/admin-[^"]+\.css)" id="admin-css" disabled \/>/);
      assert.ok(link, "index.html must link the built admin stylesheet, disabled");
      assert.ok(existsSync(join(DIST, link[1])), `dist/${link[1]} is missing`);
    });
  });

  // .claude/specs/2026-12-29-critical-path-diet.md, R14 and R17.
  describe("the Activity section's and the chat's stylesheets", () => {
    const html = () => readFileSync(join(DIST, "index.html"), "utf8");
    const stylesheet = () => readdirSync(join(DIST, "assets")).find((name) => /^styles-.*\.css$/.test(name));

    for (const name of ["activity", "chat"]) {
      it(`links ${name}.css disabled, straight after styles.css, and outright without JavaScript`, () => {
        const link = html().match(
          new RegExp(`<link rel="stylesheet" href="(assets/${name}-[^"]+\\.css)" id="${name}-css" disabled />`),
        );
        assert.ok(link, `index.html must link the built ${name} stylesheet, disabled`);
        assert.ok(existsSync(join(DIST, link[1])), `dist/${link[1]} is missing`);
        assert.ok(
          html()
            .match(/<noscript>[\s\S]*?<\/noscript>/)[0]
            .includes(`href="${link[1]}"`),
        );
        const order = [...html().matchAll(/<link rel="stylesheet" href="assets\/([a-z-]+?)-[^"]{8}\.css"/g)];
        assert.deepEqual(
          order.slice(0, 3).map((match) => match[1]),
          ["styles", "activity", "chat"],
        );
      });
    }

    it("hold every rule named after them: styles.css keeps the launcher and shared lists", () => {
      const own = /\.(act|chat|ai|activity)-[\w-]+|#(activity|ai|chat-[\w-]+)\b/;
      const kept = /\.chat-(widget|toggle-btn)\b|\.(activity|chat)-styled/;
      const css = readFileSync(join(DIST, "assets", stylesheet()), "utf8");
      const left = [...css.matchAll(/([^{};]+)\{/g)]
        .map((match) => match[1])
        // Lists inside :is(), :where() and :has() are one selector.
        .filter((list) => !list.startsWith("@"))
        .filter((list) =>
          list
            .replace(/\((?:[^()]|\([^()]*\))*\)/g, (inner) => inner.replaceAll(",", " "))
            .split(",")
            .every((selector) => own.test(selector) && !kept.test(selector)),
        );
      assert.deepEqual(left, []);
    });
  });

  describe("account code and the chat's vendored scripts", () => {
    it("ship, and index.html fetches none of them", () => {
      const html = readFileSync(join(DIST, "index.html"), "utf8");
      const link = html.match(
        /<link rel="stylesheet" href="(assets\/auth-modal-[^"]+\.css)" id="auth-modal-css" disabled \/>/,
      );
      assert.ok(link, "index.html must link the built account stylesheet, disabled");
      assert.ok(existsSync(join(DIST, link[1])), `dist/${link[1]} is missing`);
      assert.doesNotMatch(html, /<script[^>]*(auth-ui|vendor\/)/);
    });

    // Un-hashed, a returning visitor could keep the old sanitizer for an hour, and
    // the service worker for a visit longer, after the release that fixed it.
    it("load the vendored scripts from paths that change when they do", () => {
      const assets = join(DIST, "assets");
      const js = readdirSync(assets)
        .filter((name) => name.endsWith(".js"))
        .map((name) => readFileSync(join(assets, name), "utf8"))
        .join("\n");
      for (const name of ["purify", "marked"]) {
        const loaded = js.match(new RegExp(`vendor/${name}\\.min-[\\w-]{8}\\.js`))?.[0];
        assert.ok(loaded, `no chunk loads vendor/${name}.min-<hash>.js`);
        assert.doesNotMatch(js, new RegExp(`vendor/${name}\\.min\\.js"`));
        assert.deepEqual(
          readFileSync(join(DIST, loaded)),
          readFileSync(join(ROOT, "frontend", "vendor", `${name}.min.js`)),
          `dist/${loaded} is not the vendored file`,
        );
      }
    });
  });

  // R7 (.claude/specs/2026-12-24-integration.md): the old Hunter page is gone.
  // The React Hunter is built from apps/hunter/, apart from this build, and
  // the manifest's share target opens it.
  describe("hunter", () => {
    it("emits no old hunter.html, hunter-* assets or .hunter- stylesheet rules", () => {
      assert.equal(existsSync(join(DIST, "hunter.html")), false, "the old dist/hunter.html must not ship");
      const assets = readdirSync(join(DIST, "assets"));
      assert.deepEqual(
        assets.filter((name) => /^hunter-/.test(name)),
        [],
        "the SPA build must not emit hunter-* assets",
      );
      for (const name of assets.filter((file) => /\.css$/.test(file))) {
        assert.doesNotMatch(readFileSync(join(DIST, "assets", name), "utf8"), /\.hunter-/, name);
      }
    });

    it("is the manifest's share target", () => {
      const manifest = JSON.parse(readFileSync(join(DIST, "manifest.json"), "utf8"));
      assert.deepEqual(manifest.share_target, {
        action: "/hunter/",
        method: "GET",
        params: { title: "title", text: "text", url: "url" },
      });
    });
  });

  // ADR-038 (R25): Quant is built independently from apps/quant/ into dist/quant/ at
  // deploy time. The portfolio frontend build must emit zero legacy quant
  // assets or CSS rules, and sw.js must explicitly bypass /quant routes.
  describe("quant product separation (ADR-038)", () => {
    it("emits no legacy quant.html, quant-* assets, or .quant- stylesheet rules", () => {
      assert.equal(existsSync(join(DIST, "quant.html")), false, "legacy dist/quant.html must not ship");
      const quantAssets = readdirSync(join(DIST, "assets")).filter((name) => /^quant-/.test(name));
      assert.deepEqual(quantAssets, [], "portfolio build must not emit quant-* assets");
      for (const name of readdirSync(join(DIST, "assets")).filter((file) => /^(styles|admin)-.*\.css$/.test(file))) {
        const css = readFileSync(join(DIST, "assets", name), "utf8");
        assert.doesNotMatch(css, /\.quant-/, name);
        assert.doesNotMatch(css, /--q-[a-z0-9-]+/, name);
      }
    });

    it("keeps Quant out of sw.js precache and sitemap, and bypasses /quant in sw.js", () => {
      const sw = readFileSync(join(DIST, "sw.js"), "utf8");
      const { precache } = readSw();
      assert.ok(!precache.some((u) => u.includes("quant")), "sw.js must not precache any quant URL");
      assert.match(sw, /url\.pathname === (["'])\/quant\1 \|\| url\.pathname\.startsWith\((["'])\/quant\/\2\)/);
      assert.doesNotMatch(readFileSync(join(DIST, "sitemap.xml"), "utf8"), /quant/);
    });
  });

  describe("privacy note", () => {
    it("ships as a static page with no inline script", () => {
      const html = readFileSync(join(DIST, "privacy.html"), "utf8");
      const csp = html.match(/http-equiv="Content-Security-Policy"\s+content="([^"]+)"/);
      assert.ok(csp, "privacy.html carries its own CSP");
      assert.doesNotMatch(csp[1], /unsafe-inline/);
      assert.match(csp[1], /script-src 'self';/);
      // Every <script> names a file; none carries a body.
      for (const tag of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)) {
        assert.match(tag[1], /src="assets\//, `inline or unhashed script: ${tag[0].slice(0, 80)}`);
        assert.equal(tag[2].trim(), "");
      }
    });

    it("is linked from every place that collects data, and from the sitemap", () => {
      const index = readFileSync(join(DIST, "index.html"), "utf8");
      const linkIn = (html, marker) => {
        const at = html.indexOf(marker);
        assert.notEqual(at, -1, `${marker} not found`);
        return html.slice(at, at + 1500).includes('href="/privacy"');
      };
      assert.ok(linkIn(index, 'class="contact-form-privacy"'), "the contact form links the note");
      assert.ok(linkIn(index, 'id="register-submit-btn"'), "the registration form links the note");
      assert.match(readFileSync(join(DIST, "sitemap.xml"), "utf8"), /<loc>https:\/\/rjasti\.com\/privacy<\/loc>/);
    });
  });

  describe("shipped references", () => {
    it("no page or manifest points at an un-hashed image or PDF", () => {
      const pages = files.filter((f) => f.endsWith(".html") || f === "manifest.json");
      assert.ok(pages.length > 0, "no shipped pages found");

      for (const rel of pages) {
        const text = readFileSync(join(DIST, rel), "utf8");
        // URL-bearing attributes only. `download="Rajeev_Jasti_Resume.pdf"` is a
        // save-as name, not a URL, and is deliberately left un-hashed.
        const urls = [...text.matchAll(/(?:href|src|content)="([^"]+)"/g)].map((m) => m[1]);
        for (const url of urls) {
          const ext = extname(url.split("?")[0]);
          if (!HASHED_EXTENSIONS.has(ext)) continue;
          assert.match(url, /-[A-Za-z0-9_-]{8}\.[A-Za-z0-9]+$/, `${rel} references un-hashed asset ${url}`);
        }
      }
    });
  });

  // Codebase review U12: a page painted dark, then switched to a saved light
  // theme at DOMContentLoaded. The pre-paint script has to
  // ship hashed, and run before anything on the page.
  describe("theme pre-paint", () => {
    it("/privacy loads a hashed pre-paint script", () => {
      const text = readFileSync(join(DIST, "privacy.html"), "utf8");
      const script = text.match(/<script src="(assets\/theme-prepaint-[A-Za-z0-9_-]{8}\.js)"><\/script>/);
      assert.ok(script, "it does not load the hashed pre-paint script");
      assert.ok(existsSync(join(DIST, script[1])), `it names ${script[1]}, which did not ship`);
      // Nothing may paint before the theme is known.
      assert.ok(
        text
          .slice(text.indexOf("<body>") + "<body>".length)
          .trimStart()
          .startsWith(script[0]),
        "something in the page comes before the pre-paint script",
      );
    });
  });

  describe("CACHE_NAME versioning", () => {
    it("is stable when nothing changes", () => {
      build();
      assert.strictEqual(readSw().cacheName, sw.cacheName);
    });

    // The worker's expiry sweep and old-cache purge only run on activate, and
    // activate only runs when sw.js changes. Versioning off the precache URL
    // list alone left files outside it (a vendored library, the manifest) able
    // to ship without bumping the worker at all.
    for (const target of ["vendor/purify.min.js", "manifest.json"]) {
      it(`changes when only ${target} changes`, () => {
        const source = join(ROOT, "frontend", target);
        const original = readFileSync(source);
        try {
          writeFileSync(source, Buffer.concat([original, Buffer.from("\n")]));
          build();
          assert.notStrictEqual(
            readSw().cacheName,
            sw.cacheName,
            `a deploy changing only ${target} produced a byte-identical worker`,
          );
        } finally {
          writeFileSync(source, original);
        }
      });
    }

    // The build finds both constants by their source text. Double quotes, which
    // Prettier writes, used to stop CACHE_NAME matching without failing the
    // build: the worker would ship under the name in its source, and no deploy
    // would purge the caches of the one before it. These edits do not change
    // what the worker does, so sw-update.test.js can read the file meanwhile.
    const withSw = (edit, check) => {
      const source = join(ROOT, "frontend", "sw.js");
      const original = readFileSync(source, "utf8");
      const edited = edit(original);
      assert.notStrictEqual(edited, original, "the edit to sw.js did not apply");
      try {
        writeFileSync(source, edited);
        check();
      } finally {
        writeFileSync(source, original);
      }
    };

    it("is content-hashed whichever quotes sw.js uses", () => {
      const swapQuotes = (text) =>
        text.replace(/(const CACHE_NAME = )(["'])([^"']*)\2/, (_, head, quote, name) => {
          const other = quote === '"' ? "'" : '"';
          return `${head}${other}${name}${other}`;
        });
      withSw(swapQuotes, () => {
        build();
        // hash8 is base64url, lowercased, so "-" and "_" are in its alphabet.
        assert.match(readSw().cacheName, /^rj-portfolio-[a-z0-9_-]{8}$/);
      });
    });

    for (const name of ["CACHE_NAME", "PRECACHE_URLS"]) {
      it(`fails the build when ${name} cannot be rewritten`, () => {
        withSw(
          (text) => text.replace(`const ${name} =`, `let ${name} =`),
          () => assert.throws(build, new RegExp(`sw\\.js: ${name} was not rewritten`)),
        );
      });
    }
  });
});

describe("build: size budget", () => {
  const readBudgets = (name = "BUDGETS_KIB") =>
    readFileSync(join(ROOT, "scripts", "build.mjs"), "utf8").match(new RegExp(`const ${name} = (\\{[^}]*\\});`))[1];
  const parseBudgets = (name) => JSON.parse(readBudgets(name).replace(/(\w+):/g, '"$1":'));

  // Quant is budgeted independently inside `apps/quant/scripts/check-budget.mjs`
  // (ADR-038), and each app under apps/ by its own build.
  const shippedKib = (extension) =>
    walk(join(DIST, "assets"))
      .filter((rel) => rel.endsWith(extension) && !rel.endsWith(".map"))
      .reduce((total, rel) => total + statSync(join(DIST, "assets", rel)).size, 0) / 1024;

  before(() => {
    build();
  });

  // Sourcemaps are four times the size of the code they describe. Counting them
  // would make the budget a measure of how much debug information ships, which
  // is not what anyone is trying to hold the line on.
  it("measures minified code only, not sourcemaps or images", () => {
    const budgets = parseBudgets("BUDGETS_KIB");
    for (const [kind, ceiling] of Object.entries(budgets)) {
      const used = shippedKib(`.${kind}`);
      assert.ok(used > 0, `no shipped .${kind} found under dist/assets`);
      assert.ok(used <= ceiling, `${kind} is ${used.toFixed(1)} KiB, over its ${ceiling} KiB budget`);
    }
  });

  // The gate is the point. A budget the build reports but does not enforce is a
  // log line, and this is the case that would have caught it being one.
  it("fails the build when a budget is breached", () => {
    const source = join(ROOT, "scripts", "build.mjs");
    const original = readFileSync(source, "utf8");
    try {
      writeFileSync(
        source,
        original.replace(/const BUDGETS_KIB = \{[^}]*\};/, "const BUDGETS_KIB = { js: 1, css: 1 };"),
      );
      assert.throws(build, /Size budget exceeded/);
    } finally {
      writeFileSync(source, original);
    }
  });

  // The critical path is the precache shell - what every first load fetches.
  // The totals above cannot see a lazy module turning eager; this line can.
  const criticalKib = (extension) =>
    readSw()
      .precache.filter((url) => url.endsWith(extension))
      .reduce((total, url) => total + statSync(join(DIST, url.slice(1))).size, 0) / 1024;

  it("holds the critical path to its own budget line", () => {
    const budgets = parseBudgets("CRITICAL_BUDGETS_KIB");
    assert.deepEqual(Object.keys(budgets).sort(), ["css", "js"]);
    for (const [kind, ceiling] of Object.entries(budgets)) {
      const used = criticalKib(`.${kind}`);
      assert.ok(used > 0, `no critical-path .${kind} in the precache shell`);
      assert.ok(used <= ceiling, `critical ${kind} is ${used.toFixed(1)} KiB, over its ${ceiling} KiB budget`);
    }
  });

  it("fails the build when the critical-path budget is breached, even with the totals intact", () => {
    const source = join(ROOT, "scripts", "build.mjs");
    const original = readFileSync(source, "utf8");
    try {
      writeFileSync(
        source,
        original.replace(/const CRITICAL_BUDGETS_KIB = \{[^}]*\};/, "const CRITICAL_BUDGETS_KIB = { js: 1, css: 1 };"),
      );
      assert.throws(
        build,
        (error) => /Size budget exceeded/.test(String(error.stderr)) && /critical js/.test(String(error.stderr)),
      );
    } finally {
      writeFileSync(source, original);
    }
  });

  // The palette editor is ~58 KB that most visitors never open. main.js loads
  // it on the first click of #palette-toggle, so its markup ids must ship in a
  // lazy chunk and in nothing the first load fetches.
  it("keeps the theme editor out of the critical path", () => {
    build();
    const marker = "theme-customizer-apply";
    const shellJs = readSw().precache.filter((url) => url.endsWith(".js"));
    for (const url of shellJs) {
      assert.ok(
        !readFileSync(join(DIST, url.slice(1)), "utf8").includes(marker),
        `${url} is on the critical path and carries the theme editor`,
      );
    }
    const lazy = walk(join(DIST, "assets")).filter(
      (rel) =>
        rel.endsWith(".js") &&
        !shellJs.includes(`/assets/${rel}`) &&
        readFileSync(join(DIST, "assets", rel), "utf8").includes(marker),
    );
    assert.ok(lazy.length > 0, "the theme editor is not in any lazy chunk");
  });
});

/* The shipped copies of DOMPurify and marked are copied out of node_modules by
   hand (frontend/vendor/README.md), and nothing checked they were still the
   same bytes. CI's blocking `npm audit --omit=dev` audits node_modules, so
   without this it would be auditing versions that do not ship. */
describe("vendored libraries", () => {
  for (const [shipped, source] of [
    ["frontend/vendor/purify.min.js", "node_modules/dompurify/dist/purify.min.js"],
    ["frontend/vendor/marked.min.js", "node_modules/marked/marked.min.js"],
  ]) {
    it(`${shipped} is byte-identical to ${source}`, () => {
      assert.ok(
        readFileSync(join(ROOT, shipped)).equals(readFileSync(join(ROOT, source))),
        `${shipped} has drifted from ${source}: re-copy it (frontend/vendor/README.md)`,
      );
    });
  }
});

/* S15 and S16 (docs/review/codebase_review_20260924.md). The shipped page's CSP
   named `http://localhost:8000` and `http://127.0.0.1:8000` - origins for
   serving frontend/ on a developer's machine - and let images load from any
   HTTPS origin. The build strips the first from dist/ only, and the source
   narrows the second. */
describe("build: shipped Content-Security-Policy", () => {
  const cspOf = (file) =>
    readFileSync(file, "utf8").match(/http-equiv="Content-Security-Policy"\s+content="([^"]*)"/)[1];
  const directive = (csp, name) =>
    csp
      .split(";")
      .map((part) => part.trim())
      .find((part) => part.startsWith(`${name} `)) || "";

  let shipped;
  let source;
  before(() => {
    build();
    shipped = cspOf(join(DIST, "index.html"));
    source = cspOf(join(ROOT, "frontend", "index.html"));
  });

  it("drops the loopback API origins from the page that ships", () => {
    const connect = directive(shipped, "connect-src");
    assert.doesNotMatch(connect, /localhost|127\.0\.0\.1/);
    assert.match(connect, /'self'/);
    assert.match(connect, /https:\/\/formsubmit\.co/, "the contact form's fallback still needs it");
  });

  it("keeps them in the source, which is what local development serves", () => {
    assert.match(directive(source, "connect-src"), /http:\/\/localhost:8000 http:\/\/127\.0\.0\.1:8000/);
  });

  it("drops them from every shipped page that has a policy, not index.html alone", () => {
    // The old admin.html - the signed-in page that showed visitor emails and
    // IP addresses - carried the same two origins in its source, and the strip
    // used to run for index.html only (20260928-S1). That page is gone; the
    // strip still runs for every page that ships a policy.
    const pages = readdirSync(DIST).filter((name) => name.endsWith(".html"));
    const withPolicy = pages.filter((name) =>
      readFileSync(join(DIST, name), "utf8").includes("Content-Security-Policy"),
    );
    assert.ok(withPolicy.includes("index.html"), "the SPA ships a policy");
    assert.ok(withPolicy.length > 1, "more than index.html ships a policy: the scan must not be index-only");
    for (const name of withPolicy) {
      assert.doesNotMatch(directive(cspOf(join(DIST, name)), "connect-src"), /localhost|127\.0\.0\.1/, name);
    }
  });

  it("allows images from this origin and data: URIs only", () => {
    assert.equal(directive(shipped, "img-src"), "img-src 'self' data:");
  });

  /* #11 (2026-11-08): `form-action https://formsubmit.co` let a form post to
     any FormSubmit inbox, so a form smuggled into the page - a chat reply's,
     say - could relay what a visitor typed to an attacker's address. The
     directive is pinned to the contact form's own action, path and all, and
     the two must not drift: a narrower CSP than the action breaks the form's
     no-fetch fallback, a wider one reopens the relay. */
  it("pins form-action to the contact form's action, in the source and the build", () => {
    const actionOf = (file) => {
      const tag = readFileSync(file, "utf8").match(/<form\b[^>]*\bid="contact-form"[^>]*>/);
      assert.ok(tag, `${file} has no #contact-form`);
      return tag[0].match(/\baction="([^"]*)"/)[1];
    };
    for (const [csp, file] of [
      [source, join(ROOT, "frontend", "index.html")],
      [shipped, join(DIST, "index.html")],
    ]) {
      const action = actionOf(file);
      assert.equal(action, "https://formsubmit.co/inboxtorj@gmail.com", file);
      assert.equal(directive(csp, "form-action"), `form-action ${action}`, file);
      // No bare host: every source names a path, so no other inbox matches.
      for (const src of directive(csp, "form-action").split(/\s+/).slice(1)) {
        assert.match(src, /^https:\/\/[^/]+\/.+/, `form-action allows a whole host: ${src}`);
      }
    }
  });

  it("still pins every inline script the shipped page carries", async () => {
    const { createHash } = await import("node:crypto");
    const html = readFileSync(join(DIST, "index.html"), "utf8");
    const bodies = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
    assert.ok(bodies.length > 0);
    for (const body of bodies) {
      const pin = `'sha256-${createHash("sha256").update(body).digest("base64")}'`;
      assert.ok(directive(shipped, "script-src").includes(pin), `unpinned inline script: ${body.slice(0, 40)}`);
    }
  });
});
