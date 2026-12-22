import { describe, it, before, after } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { JSDOM } from "jsdom";

/* The landing view's résumé actions (spec 2026-11-11-ux-micro-features, R7
   and R8 as amended 2026-11-11, then the owner's pick of the split pill):
   [About me] [Résumé | ↓]. The word routes to #resume the way "See my
   experience" did; the ↓ half downloads the PDF with the toast resume-pdf.js
   already gives the Experience link. Read from the real index.html, so a
   markup change that breaks the contract breaks this. */

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const INDEX = fs.readFileSync(path.join(__dirname, "..", "index.html"), "utf8");
const page = new JSDOM(INDEX).window.document;
const actions = page.querySelector("#home .home-actions");

describe("R7: the landing actions row in index.html", () => {
  it("holds About me (outlined) and the split pill, whose halves are view then download", () => {
    const links = [...actions.querySelectorAll("a")];
    assert.equal(links.length, 3);
    assert.match(links[0].textContent, /About me/);
    assert.equal(links[0].dataset.target, "about");
    assert.ok(links[0].classList.contains("home-btn--outline"), "the résumé pill is the filled primary now");
    assert.equal(links[1].id, "home-resume-section");
    assert.equal(links[2].id, "home-resume-download");
    // One pill: both halves share the .home-resume wrapper.
    assert.equal(links[1].parentElement, links[2].parentElement);
    assert.ok(links[1].parentElement.classList.contains("home-resume"));
  });

  it('the "Résumé" half routes to #resume through nav-cta and data-target', () => {
    const view = page.getElementById("home-resume-section");
    assert.equal(view.getAttribute("href"), "#resume");
    assert.equal(view.dataset.target, "resume");
    assert.ok(view.classList.contains("nav-cta"));
    assert.equal(view.textContent.trim(), "Résumé", "the visible word is its whole name");
    assert.ok(!view.hasAttribute("download"));
  });

  it("the ↓ half downloads the résumé PDF and is named for what it does", () => {
    const dl = page.getElementById("home-resume-download");
    assert.equal(dl.tagName, "A");
    assert.ok(!dl.classList.contains("nav-cta"), "a download, not a route");
    assert.ok(!dl.hasAttribute("data-target"));
    assert.ok(dl.hasAttribute("download"));
    assert.equal(
      dl.getAttribute("href"),
      page.getElementById("resume-pdf-view").getAttribute("href"),
      "the same résumé URL the Experience section uses",
    );
    assert.equal(dl.getAttribute("aria-label"), "Download résumé (PDF)");
    assert.equal(dl.getAttribute("title"), "Download résumé (PDF)");
    assert.equal(dl.textContent.trim(), "", "icon only - the label carries the name");
    const icon = dl.querySelector("i");
    assert.ok(icon.classList.contains("fa-arrow-down"));
    assert.equal(icon.getAttribute("aria-hidden"), "true");
  });

  it('"See my experience" is gone, and nothing carries an inline handler', () => {
    assert.doesNotMatch(actions.textContent, /See my experience/);
    assert.equal(actions.querySelector("button, [hidden], [aria-controls]"), null, "no disclosure left behind");
    const attrs = [...actions.querySelectorAll("*")].flatMap((el) => [...el.attributes].map((a) => a.name));
    assert.deepEqual(
      attrs.filter((name) => /^on/i.test(name)),
      [],
    );
  });
});

describe("R8: the Résumé pill reaches the download toast", () => {
  let dom;

  before(async () => {
    dom = new JSDOM(`<!doctype html><html><body>${actions.outerHTML}<div id="toast-container"></div></body></html>`, {
      url: "https://rjasti.com/",
      pretendToBeVisual: true,
    });
    const { window } = dom;
    window.matchMedia = () => ({
      matches: false,
      addEventListener() {},
      removeEventListener() {},
      addListener() {},
      removeListener() {},
    });
    global.window = window;
    global.document = window.document;
    global.HTMLElement = window.HTMLElement;
    global.requestAnimationFrame = (cb) => window.requestAnimationFrame(cb);
    const { initResumePdf } = await import("../js/resume-pdf.js");
    initResumePdf();
  });

  after(() => {
    dom.window.close();
    for (const k of ["window", "document", "HTMLElement", "requestAnimationFrame"]) delete global[k];
  });

  it('shows the same "Downloading the resume…" toast as the Experience link', () => {
    const { window } = dom;
    // jsdom does not download; stop the default after the handlers have run.
    window.document.addEventListener("click", (event) => event.preventDefault());
    window.document
      .getElementById("home-resume-download")
      .dispatchEvent(new window.MouseEvent("click", { bubbles: true, cancelable: true }));
    const toast = window.document.querySelector("#toast-container .toast");
    assert.ok(toast?.classList.contains("toast-success"));
    assert.match(toast.textContent, /Downloading the resume/);
  });
});
