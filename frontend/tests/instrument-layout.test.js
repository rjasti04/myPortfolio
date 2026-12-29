// The Instrument layout (.claude/specs/2026-12-29-instrument-look.md, R14 to
// R20): what the stylesheet and the markup have to say for it to hold. Boxes
// are measured in the browser, by apps/portfolio/e2e/layout.spec.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

const dir = path.dirname(fileURLToPath(import.meta.url));
const read = (file) => fs.readFileSync(path.join(dir, "..", file), "utf8");
const css = (file) => read(file).replace(/\/\*[\s\S]*?\*\//g, "");
const STYLES = css("styles.css");
const ADMIN = css("admin.css");
const { document } = new JSDOM(read("index.html")).window;

/** The body of the first rule whose whole selector is `selector`. */
function rule(text, selector) {
  const at = text.search(new RegExp(`(^|\\n)\\s*${selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")} \\{`));
  assert.notEqual(at, -1, `no rule for ${selector}`);
  return text.slice(text.indexOf("{", at) + 1, text.indexOf("}", at));
}

test("R14: the figures are one panel, and each draws its own dividers inside it", () => {
  for (const [text, panel, figure] of [
    [STYLES, ".stats-grid", ".stat-card"],
    [ADMIN, ".admin-kpis", ".admin-kpi"],
  ]) {
    assert.match(text, new RegExp(`\\${panel} \\{[^}]*overflow: hidden`), `${panel} clips the outermost lines`);
    const body = rule(text, figure);
    for (const line of ["top: -1px", "left: -1px", "border-width: 1px 0 0 1px"]) {
      assert.ok(body.includes(line), `${figure} has no ${line}`);
    }
  }
  const panel = document.querySelector(".stats-grid");
  assert.ok(panel.classList.contains("glass-light"));
  assert.equal(panel.querySelectorAll(".glass-light").length, 0, "a figure is not a panel of its own");
});

test("R16: a job reads company, roles, then dates and place", () => {
  const jobs = document.querySelectorAll("#resume .item > .job");
  assert.ok(jobs.length > 0);
  for (const job of jobs) {
    const [who, groups] = job.children;
    assert.equal(who.className, "job-who");
    assert.deepEqual(
      [...who.children].map((part) => part.className || part.tagName),
      ["H2", "experience-roles", "item-header"],
    );
    assert.equal(groups.className, "job-groups");
    assert.ok([...groups.children].every((group) => group.matches("details.exp-group")));
  }
  assert.match(rule(STYLES, "#resume .item-bullets li"), /max-width: var\(--measure\)/);
});

test("R17: a long terminal session does not size the page", () => {
  const panel = rule(STYLES, ".terminal-panel");
  assert.match(panel, /[^-]height: 0;/);
  assert.match(panel, /min-height: 100%/);
  assert.match(panel, /position: relative/, "the hidden key hints would stretch the page");
});

test("R20: on a phone, what floats stands over the chat button", () => {
  const phone =
    /@media \(width <=640px\) \{\s*\.toast-container,\s*\.update-banner,\s*\.mobile-wayfinding-hint \{([^}]*)\}/;
  assert.match(STYLES.match(phone)?.[1] ?? "", /bottom: var\(--chat-fab-clearance\)/);
  // Later than the rules it overrides, which weigh the same.
  for (const selector of [".toast-container", ".update-banner", ".mobile-wayfinding-hint"]) {
    assert.ok(STYLES.search(phone) > STYLES.indexOf(`\n${selector} {`), selector);
  }
});
