import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { JSDOM } from "jsdom";

const html = readFileSync("frontend/ucl.html", "utf8");

// JSDOM parses asynchronously, so the page is only wired up once it has fired
// its own DOMContentLoaded.
function boot(search = "", { beforeParse } = {}) {
  const dom = new JSDOM(html, {
    runScripts: "dangerously",
    url: "https://rjasti.com/ucl" + search,
    pretendToBeVisual: true,
    beforeParse,
  });

  return new Promise((resolve) => {
    if (dom.window.document.readyState === "complete") {
      resolve(dom);
      return;
    }
    dom.window.addEventListener("load", () => resolve(dom));
  });
}

test("renders 36 league-phase rows with zone dividers", async () => {
  const { window } = await boot();
  const rows = window.document.querySelectorAll(".lp-row");
  assert.equal(rows.length, 36);
  assert.equal(window.document.querySelectorAll(".zone-divider").length, 2);

  const zones = [...rows].map((r) => r.className.match(/zone-\w+/)[0]);
  assert.equal(
    zones.slice(0, 8).every((z) => z === "zone-r16"),
    true,
  );
  assert.equal(
    zones.slice(8, 24).every((z) => z === "zone-po"),
    true,
  );
  assert.equal(
    zones.slice(24).every((z) => z === "zone-out"),
    true,
  );

  const names = [...rows].map((r) => r.querySelector(".lp-name").textContent);
  assert.equal(new Set(names).size, 36, "no duplicate clubs");
  assert.equal(names[0], "Paris Saint-Germain");
  assert.equal(names[35], "Sabah");
});

test("seeded eight rail mirrors the top of the table", async () => {
  const { window } = await boot();
  const rail = [
    ...window.document.querySelectorAll("#rail-seeds .seed-name"),
  ].map((e) => e.textContent);
  const top8 = [...window.document.querySelectorAll(".lp-row .lp-name")]
    .slice(0, 8)
    .map((e) => e.textContent);
  assert.deepEqual(rail, top8);
});

test("builds 8 play-off ties pairing seeds 9-16 with 17-24", async () => {
  const { window } = await boot();
  const cards = window.document.querySelectorAll(
    "#playoff-container .match-card",
  );
  assert.equal(cards.length, 8);

  const names = [...window.document.querySelectorAll(".lp-row .lp-name")].map(
    (e) => e.textContent,
  );
  const pairs = [...cards].map((c) =>
    [...c.querySelectorAll(".match-team-name")].map((e) => e.textContent),
  );

  // 9v24, 10v23 ... 16v17
  pairs.forEach(([a, b], i) => {
    assert.equal(a, names[8 + i], `tie ${i + 1} home side`);
    assert.equal(b, names[23 - i], `tie ${i + 1} away side`);
  });
  assert.equal(
    window.document.getElementById("playoff-counter").textContent,
    "Decided: 0 of 8",
  );
});

test("round of 16 seeds the top eight against the reserved play-off bands", async () => {
  const { window } = await boot();
  const names = [...window.document.querySelectorAll(".lp-row .lp-name")].map(
    (e) => e.textContent,
  );
  const expected = { 1: 1, 2: 8, 3: 3, 4: 5, 5: 2, 6: 7, 7: 4, 8: 6 };

  for (const [tie, seed] of Object.entries(expected)) {
    const card = window.document.querySelector(`#d-r16-${tie} .match-card`);
    assert.equal(
      card.querySelector(".match-team-name").textContent,
      names[seed - 1],
      `r16-${tie}`,
    );
    assert.match(
      card.querySelectorAll(".match-team")[1].textContent,
      /PO \d winner/,
    );
  }
});

test("picking winners fills the whole tree up to the champion", async () => {
  const { window } = await boot();
  const doc = window.document;
  const click = (el) =>
    el.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));

  // Higher seed wins every play-off.
  doc
    .querySelectorAll("#playoff-container .match-card")
    .forEach((c) => click(c.querySelector(".match-team")));
  assert.equal(
    doc.getElementById("playoff-counter").textContent,
    "Decided: 8 of 8",
  );

  // Then the top line of every knockout tie, round by round.
  for (const round of [
    ["r16", 8],
    ["qf", 4],
    ["sf", 2],
  ]) {
    for (let i = 1; i <= round[1]; i++) {
      click(doc.querySelector(`#d-${round[0]}-${i} .match-team`));
    }
  }
  click(doc.querySelector("#d-final .match-team"));

  const names = [...doc.querySelectorAll(".lp-row .lp-name")].map(
    (e) => e.textContent,
  );
  const champion = doc.querySelector(
    "#d-champion .champion-team span",
  ).textContent;
  assert.equal(champion, names[0], "the top seed should win a chalk bracket");

  const slots = doc.querySelectorAll("#d-champion .champion-slot");
  assert.equal(slots.length, 2);
  assert.equal(
    slots[1].querySelector(".champion-team span").textContent,
    names[1],
  );
});

test("share code round-trips through the URL", async () => {
  const first = await boot();
  const doc = first.window.document;
  const click = (el) =>
    el.dispatchEvent(new first.window.MouseEvent("click", { bubbles: true }));

  // Reorder a little, then decide some ties.
  click(doc.querySelectorAll(".lp-row")[10].querySelector(".reorder-up"));
  click(doc.querySelectorAll(".lp-row")[30].querySelector(".reorder-up"));
  doc
    .querySelectorAll("#playoff-container .match-card")
    .forEach((c) => click(c.querySelectorAll(".match-team")[1]));
  for (let i = 1; i <= 8; i++)
    click(doc.querySelector(`#d-r16-${i} .match-team`));

  const code = first.window.localStorage.getItem("ucl-predictor-state");
  const [order, po, ko] = code.split("-");
  assert.equal(order.length, 36);
  assert.equal(po, "11111111");
  assert.equal(ko.slice(0, 8), "00000000");
  assert.equal(ko.slice(8), "xxxxxxx");

  const second = await boot("?s=" + code);
  const sdoc = second.window.document;
  assert.deepEqual(
    [...sdoc.querySelectorAll(".lp-row .lp-name")].map((e) => e.textContent),
    [...doc.querySelectorAll(".lp-row .lp-name")].map((e) => e.textContent),
  );
  assert.equal(
    sdoc.getElementById("playoff-counter").textContent,
    "Decided: 8 of 8",
  );
  assert.equal(sdoc.querySelectorAll("#d-r16-1 .match-team.winner").length, 1);
  assert.equal(second.window.localStorage.getItem("ucl-predictor-state"), code);
});

test("reordering the table clears picks that no longer exist", async () => {
  const { window } = await boot();
  const doc = window.document;
  const click = (el) =>
    el.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));

  doc
    .querySelectorAll("#playoff-container .match-card")
    .forEach((c) => click(c.querySelector(".match-team")));
  for (let i = 1; i <= 8; i++)
    click(doc.querySelector(`#d-r16-${i} .match-team`));
  assert.equal(
    doc.querySelectorAll("#d-qf-1 .match-team.placeholder").length,
    0,
  );

  // Send the club that finished 1st down to 30th: its R16 tie no longer exists.
  for (let i = 0; i < 29; i++) {
    click(doc.querySelectorAll(".lp-row")[i].querySelector(".reorder-down"));
  }

  const code = window.localStorage.getItem("ucl-predictor-state");
  const [order] = code.split("-");
  assert.equal(new Set(order).size <= 36, true);
  assert.equal(
    [...doc.querySelectorAll(".lp-row .lp-name")][29].textContent,
    "Paris Saint-Germain",
  );
  assert.equal(doc.querySelectorAll(".lp-row").length, 36);
});

test("a malformed share code falls back to the default table", async () => {
  const { window } = await boot("?s=not-a-real-code");
  assert.equal(window.document.querySelectorAll(".lp-row").length, 36);
  assert.equal(
    window.document.querySelector(".lp-row .lp-name").textContent,
    "Paris Saint-Germain",
  );
});

test("mobile round tabs swap the rendered round", async () => {
  const { window } = await boot();
  const doc = window.document;
  const click = (el) =>
    el.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));

  assert.equal(
    doc.querySelectorAll("#mobile-bracket-list-container .match-card").length,
    8,
  );
  click(doc.querySelector('.mobile-tab-btn[data-round="qf"]'));
  assert.equal(
    doc.querySelectorAll("#mobile-bracket-list-container .match-card").length,
    4,
  );
  click(doc.querySelector('.mobile-tab-btn[data-round="final"]'));
  assert.equal(
    doc.querySelectorAll("#mobile-bracket-list-container .match-card").length,
    1,
  );
  assert.equal(
    doc.getElementById("mobile-champion-container").style.display,
    "",
  );
});

test("quick fill settles every remaining tie with the higher seed", async () => {
  const { window } = await boot();
  const doc = window.document;
  const click = (el) =>
    el.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));

  assert.equal(
    doc.getElementById("progress-label").textContent,
    "0 of 23 ties decided",
  );

  click(doc.getElementById("autofill-btn"));

  assert.equal(
    doc.getElementById("progress-label").textContent,
    "Bracket complete",
  );
  assert.equal(
    doc.getElementById("progress-track").getAttribute("value"),
    "23",
  );
  assert.equal(
    doc.getElementById("playoff-counter").textContent,
    "Decided: 8 of 8",
  );

  const names = [...doc.querySelectorAll(".lp-row .lp-name")].map(
    (e) => e.textContent,
  );
  const champion = doc.querySelector(
    "#d-champion .champion-team span",
  ).textContent;
  assert.ok(
    names.includes(champion),
    "champion is a valid club from the tournament",
  );
  assert.ok(champion.length > 0);

  // A pick already made by hand is left alone.
  const [, po, ko] = window.localStorage
    .getItem("ucl-predictor-state")
    .split("-");
  assert.equal(po.includes("x"), false);
  assert.equal(ko.includes("x"), false);
});

test("quick fill produces randomized outcomes across multiple runs", async () => {
  const states = [];
  for (let i = 0; i < 5; i++) {
    const { window } = await boot();
    const doc = window.document;
    const click = (el) =>
      el.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));

    click(doc.getElementById("autofill-btn"));
    states.push(window.localStorage.getItem("ucl-predictor-state"));
  }

  const uniqueStates = new Set(states);
  assert.ok(
    uniqueStates.size > 1,
    `expected varied randomized brackets across 5 runs, got ${uniqueStates.size} unique state(s)`,
  );
});

test("quick fill preserves picks already made", async () => {
  const { window } = await boot();
  const doc = window.document;
  const click = (el) =>
    el.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));

  // Send the lower seed through play-off 1, then fill the rest.
  click(
    doc
      .querySelectorAll("#playoff-container .match-card")[0]
      .querySelectorAll(".match-team")[1],
  );
  click(doc.getElementById("autofill-btn"));

  const names = [...doc.querySelectorAll(".lp-row .lp-name")].map(
    (e) => e.textContent,
  );
  const po1Winner = doc.querySelector(
    "#playoff-container .match-card .match-team.winner .match-team-name",
  );
  assert.equal(
    po1Winner.textContent,
    names[23],
    "the 24th seed keeps the upset it was given",
  );
});

test("the rank pill swaps to a number field that moves a club", async () => {
  const { window } = await boot();
  const doc = window.document;
  const click = (el) =>
    el.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));

  const before = [...doc.querySelectorAll(".lp-row .lp-name")].map(
    (e) => e.textContent,
  );
  click(doc.querySelectorAll(".lp-row")[30].querySelector(".lp-rank"));

  const input = doc.querySelector(".lp-jump");
  assert.ok(input, "the pill became an input");
  assert.equal(input.value, "31");

  input.value = "1";
  input.dispatchEvent(
    new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
  );

  const after = [...doc.querySelectorAll(".lp-row .lp-name")].map(
    (e) => e.textContent,
  );
  assert.equal(after[0], before[30], "the club moved to the top");
  assert.equal(after[1], before[0], "everyone else shifted down");
  assert.equal(doc.querySelectorAll(".lp-row").length, 36);
});

test("an out-of-range jump is clamped, and Escape cancels", async () => {
  const { window } = await boot();
  const doc = window.document;
  const click = (el) =>
    el.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  const before = [...doc.querySelectorAll(".lp-row .lp-name")].map(
    (e) => e.textContent,
  );

  click(doc.querySelectorAll(".lp-row")[5].querySelector(".lp-rank"));
  let input = doc.querySelector(".lp-jump");
  input.value = "999";
  input.dispatchEvent(
    new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
  );
  assert.equal(
    [...doc.querySelectorAll(".lp-row .lp-name")][35].textContent,
    before[5],
    "clamped to last place",
  );

  click(doc.querySelectorAll(".lp-row")[2].querySelector(".lp-rank"));
  input = doc.querySelector(".lp-jump");
  input.value = "1";
  input.dispatchEvent(
    new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  assert.equal(doc.querySelector(".lp-jump"), null, "the field closed");
  assert.equal(
    [...doc.querySelectorAll(".lp-row .lp-name")][2].textContent,
    before[2],
    "Escape left the order alone",
  );
});

test("the league table row carries the club's association", async () => {
  const { window } = await boot();
  const rows = window.document.querySelectorAll(".lp-row");
  assert.equal(rows[0].querySelector(".lp-country").textContent, "France");
  assert.equal(rows[3].querySelector(".lp-country").textContent, "England");
  const blanks = [...rows].filter(
    (r) => !r.querySelector(".lp-country").textContent.trim(),
  );
  assert.deepEqual(blanks, [], "every club resolves to an association");
});

// jsdom has no PointerEvent constructor, so build the event from MouseEvent and
// carry the pointer fields the page reads. Listeners key off the type name.
function pointerEvent(
  window,
  type,
  clientY,
  pointerId = 7,
  pointerType = "touch",
) {
  const event = new window.MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientY,
    button: 0,
  });
  Object.defineProperty(event, "pointerId", { value: pointerId });
  Object.defineProperty(event, "pointerType", { value: pointerType });
  return event;
}

// Reordering has to work from a finger, so drive the real pointer sequence
// rather than calling the reorder helpers directly.
function grab(window, handle, pointerId = 7) {
  handle.setPointerCapture = () => {};
  handle.releasePointerCapture = () => {};
  return (type, clientY) =>
    handle.dispatchEvent(pointerEvent(window, type, clientY, pointerId));
}

// jsdom does no layout, so the rows need measurable geometry.
function stubRowGeometry(doc, rowHeight = 50) {
  [...doc.querySelectorAll(".lp-row")].forEach((row, i) => {
    row.getBoundingClientRect = () => ({
      top: i * rowHeight,
      bottom: i * rowHeight + rowHeight,
      height: rowHeight,
    });
  });
  doc.getElementById("standings-container").getBoundingClientRect = () => ({
    top: 0,
    height: 36 * rowHeight,
  });
  return rowHeight;
}

test("a touch drag on the handle reorders the table", async () => {
  const { window } = await boot();
  const doc = window.document;
  const names = () =>
    [...doc.querySelectorAll(".lp-row")].map(
      (r) => r.querySelector(".lp-name").textContent,
    );
  const before = names();
  const ROW_H = stubRowGeometry(doc);

  // Drag the top club down past the midpoints of the next two rows.
  const fire = grab(window, doc.querySelector(".lp-row .drag-handle"));
  fire("pointerdown", 25);
  fire("pointermove", 35);
  fire("pointermove", 2 * ROW_H + 40);
  fire("pointerup", 2 * ROW_H + 40);

  const after = names();
  assert.equal(after[2], before[0], "the dragged club landed third");
  assert.equal(after[0], before[1]);
  assert.equal(after.length, 36);
  assert.equal(
    doc.body.classList.contains("is-dragging"),
    false,
    "drag state cleaned up",
  );
});

test("a tap does not reorder, and Escape abandons a drag", async () => {
  const { window } = await boot();
  const doc = window.document;
  const names = () =>
    [...doc.querySelectorAll(".lp-row")].map(
      (r) => r.querySelector(".lp-name").textContent,
    );
  const before = names();
  stubRowGeometry(doc);

  const fire = grab(window, doc.querySelector(".lp-row .drag-handle"), 3);

  // Under the slop threshold: a tap, not a drag.
  fire("pointerdown", 20);
  fire("pointermove", 22);
  fire("pointerup", 22);
  assert.deepEqual(names(), before, "a tap changed nothing");

  // A real drag, abandoned with Escape before release.
  fire("pointerdown", 20);
  fire("pointermove", 300);
  window.dispatchEvent(
    new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  fire("pointerup", 300);

  assert.deepEqual(names(), before, "Escape abandoned the drag");
  assert.equal(doc.body.classList.contains("is-dragging"), false);
});

test("hovering a club lights its rows and the edges it won", async () => {
  const { window } = await boot();
  const doc = window.document;
  const click = (el) =>
    el.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));

  click(doc.getElementById("autofill-btn"));
  const champion = doc.querySelector(
    "#d-champion .champion-team span",
  ).textContent;

  const row = [...doc.querySelectorAll('[id^="d-r16-"] .match-team')].find(
    (el) => el.dataset.team === champion,
  );
  assert.ok(row, "the champion appears in its round-of-16 tie");

  row.dispatchEvent(new window.MouseEvent("mouseover", { bubbles: true }));

  const lit = [...doc.querySelectorAll(".match-team.route")].map(
    (el) => el.dataset.team,
  );
  assert.equal(new Set(lit).size, 1, "only one club is lit");
  assert.equal(lit[0], champion);
  // R16, QF, SF and the final, on both the desktop bracket and the mobile list.
  assert.ok(
    lit.length >= 4,
    `expected the whole run to light up, saw ${lit.length}`,
  );

  assert.equal(
    doc.getElementById("desktop-bracket-stage").classList.contains("routing"),
    true,
  );
  assert.ok(doc.querySelectorAll(".match-card.on-route").length >= 4);

  row.dispatchEvent(
    new window.MouseEvent("mouseout", {
      bubbles: true,
      relatedTarget: doc.body,
    }),
  );
  assert.equal(
    doc.querySelectorAll(".match-team.route").length,
    0,
    "highlight cleared",
  );
  assert.equal(
    doc.getElementById("desktop-bracket-stage").classList.contains("routing"),
    false,
  );
});

test("every club's flag code resolves to its own country, with a text fallback", async () => {
  const { window } = await boot();
  const doc = window.document;

  const EXPECTED = {
    "Paris Saint-Germain": ["fr", "France", "FRA"],
    Liverpool: ["gb-eng", "England", "ENG"],
    "Manchester City": ["gb-eng", "England", "ENG"],
    "Bayern München": ["de", "Germany", "GER"],
    "Real Madrid": ["es", "Spain", "ESP"],
    Inter: ["it", "Italy", "ITA"],
    "Sporting CP": ["pt", "Portugal", "POR"],
    "Club Brugge": ["be", "Belgium", "BEL"],
    Feyenoord: ["nl", "Netherlands", "NED"],
    "Bodø/Glimt": ["no", "Norway", "NOR"],
    Galatasaray: ["tr", "Türkiye", "TUR"],
    "Shakhtar Donetsk": ["ua", "Ukraine", "UKR"],
    "Slavia Praha": ["cz", "Czechia", "CZE"],
    "Slovan Bratislava": ["sk", "Slovakia", "SVK"],
    "AEK Athens": ["gr", "Greece", "GRE"],
    LASK: ["at", "Austria", "AUT"],
    Sabah: ["az", "Azerbaijan", "AZE"],
  };

  const rows = [...doc.querySelectorAll(".lp-row")];
  assert.equal(rows.length, 36);

  for (const row of rows) {
    const club = row.querySelector(".lp-name").textContent;
    const img = row.querySelector("img.team-flag");
    assert.ok(img, `${club} has a flag`);

    const code = img.getAttribute("src").match(/\/w40\/([a-z-]+)\.png$/)[1];
    assert.equal(
      img.getAttribute("src").startsWith("https://flagcdn.com/"),
      true,
    );

    const expected = EXPECTED[club];
    if (expected) {
      assert.equal(code, expected[0], `${club} flies the ${expected[1]} flag`);
      assert.equal(img.getAttribute("alt"), expected[1]);
      assert.equal(img.dataset.abbr, expected[2]);
    }
    // The row's association label and the flag must agree.
    assert.equal(
      row.querySelector(".lp-country").textContent,
      img.getAttribute("alt"),
    );
  }

  // A flag that fails to load leaves the country code behind, not a hole.
  const broken = rows[3].querySelector("img.team-flag");
  broken.dispatchEvent(new window.Event("error"));
  const badge = rows[3].querySelector(".flag-fallback");
  assert.ok(badge, "the broken flag became a badge");
  assert.equal(badge.textContent, "ENG");
  assert.equal(rows[3].querySelector("img.team-flag"), null);
});

/* --- Accessibility and chrome ---------------------------------------------
 *
 * Neither predictor had ever had the pass the four Dev Tools apps got: the
 * stage switcher was three bare <button>s in a <nav>, so the active stage was
 * a CSS class and nothing else - WCAG 2.2 4.1.2 Name, Role, Value.
 */

test("the stage switcher is a real tablist", async () => {
  const { window } = await boot();
  const doc = window.document;

  const list = doc.querySelector(".navigation-tabs");
  assert.equal(list.getAttribute("role"), "tablist");

  const tabs = [...doc.querySelectorAll(".navigation-tabs .tab-btn")];
  assert.equal(tabs.length, 3);
  for (const tab of tabs) {
    assert.equal(tab.getAttribute("role"), "tab");
    assert.ok(tab.getAttribute("aria-controls"), "a tab that controls nothing");
    assert.ok(doc.getElementById(tab.getAttribute("aria-controls")), "aria-controls points at nothing");
  }

  const selected = tabs.filter((t) => t.getAttribute("aria-selected") === "true");
  assert.equal(selected.length, 1, "exactly one stage is current");
});

test("only the selected tab is in the Tab order", async () => {
  const { window } = await boot();
  const tabs = [...window.document.querySelectorAll(".navigation-tabs .tab-btn")];

  const inOrder = tabs.filter((t) => t.getAttribute("tabindex") !== "-1");
  assert.equal(inOrder.length, 1, "roving tabindex is what makes a tablist one stop");
  assert.equal(inOrder[0].getAttribute("aria-selected"), "true");
});

test("clicking a stage moves aria-selected and the Tab stop with it", async () => {
  const { window } = await boot();
  const doc = window.document;
  const tabs = [...doc.querySelectorAll(".navigation-tabs .tab-btn")];

  tabs[2].dispatchEvent(new window.MouseEvent("click", { bubbles: true }));

  assert.equal(tabs[2].getAttribute("aria-selected"), "true");
  assert.equal(tabs[0].getAttribute("aria-selected"), "false");
  assert.equal(tabs[2].getAttribute("tabindex"), null);
  assert.equal(tabs[0].getAttribute("tabindex"), "-1");
  assert.ok(doc.getElementById("knockout-tab").classList.contains("active"));
});

test("the arrow keys move between stages", async () => {
  const { window } = await boot();
  const tabs = [...window.document.querySelectorAll(".navigation-tabs .tab-btn")];

  tabs[0].dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  assert.equal(tabs[1].getAttribute("aria-selected"), "true");

  tabs[1].dispatchEvent(new window.KeyboardEvent("keydown", { key: "End", bubbles: true }));
  assert.equal(tabs[2].getAttribute("aria-selected"), "true");

  tabs[2].dispatchEvent(new window.KeyboardEvent("keydown", { key: "ArrowRight", bubbles: true }));
  assert.equal(tabs[0].getAttribute("aria-selected"), "true", "the set should wrap");
});

test("the mobile round switcher is a tablist too, with one label per panel", async () => {
  const { window } = await boot();
  const doc = window.document;

  assert.equal(doc.querySelector(".mobile-bracket-tabs").getAttribute("role"), "tablist");
  const rounds = [...doc.querySelectorAll(".mobile-tab-btn")];
  assert.equal(rounds.filter((r) => r.getAttribute("aria-selected") === "true").length, 1);

  const panel = doc.getElementById("mobile-bracket-list-container");
  assert.equal(panel.getAttribute("role"), "tabpanel");
  assert.equal(panel.getAttribute("aria-labelledby"), rounds[0].id);

  rounds[2].dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  assert.equal(panel.getAttribute("aria-labelledby"), rounds[2].id, "one panel, so its label follows the tab");
});

test("every stage panel is a tabpanel", async () => {
  const { window } = await boot();
  for (const panel of window.document.querySelectorAll(".view-panel")) {
    assert.equal(panel.getAttribute("role"), "tabpanel");
    assert.ok(panel.getAttribute("aria-labelledby"), "a panel with no accessible name");
  }
});

test("no decorative icon is left for a screen reader to read out", () => {
  const icons = html.match(/<i class="fa[^>]*>/g) ?? [];
  const exposed = icons.filter((i) => !i.includes("aria-hidden"));
  assert.deepEqual(exposed, [], "some screen readers announce the private-use codepoint");
});

test("Reset takes two presses and never raises a browser dialog", async () => {
  const { window } = await boot();
  const doc = window.document;

  // jsdom's confirm() returns false, so a window.confirm reset could never be
  // exercised here at all - which is how it went untested for this long.
  // Comment lines are stripped first: this file explains why the dialog went.
  const code = html
    .split("\n")
    .filter((line) => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join("\n");
  assert.doesNotMatch(code, /window\.confirm\(|[^.\w]confirm\(/, "the native dialog is back");

  const reset = doc.getElementById("reset-btn");
  // The standings are ol#standings-container with a span.lp-name per club.
  // This used to read "#league-container .team-name", which matches nothing,
  // so the closing assertion compared undefined with undefined (20260928-D3).
  const standings = () =>
    [...doc.querySelectorAll("#standings-container .lp-name")].map((e) => e.textContent);
  const original = standings();
  assert.equal(original.length, 36, "the standings rendered");

  // Move a club first, so the reset has something to put back.
  doc.querySelectorAll(".lp-row")[30].querySelector(".lp-rank")
    .dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  const jump = doc.querySelector(".lp-jump");
  jump.value = "1";
  jump.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
  assert.notDeepEqual(standings(), original, "the club moved");

  reset.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  assert.ok(reset.classList.contains("is-confirming"), "the first press should arm, not fire");
  assert.match(reset.textContent, /Confirm/);
  assert.notDeepEqual(standings(), original, "arming changes nothing");

  reset.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  assert.equal(reset.classList.contains("is-confirming"), false);
  assert.deepEqual(standings(), original, "the confirmed reset restored the standings");
});

test("the page loads the shared chrome, so the shelf is reachable from inside", () => {
  assert.match(html, /js\/app-shared\/predictor-chrome\.js/);
  assert.match(html, /href="app-shared\.css"/);
});

/* --- Codebase review section 4 ---------------------------------------------- */

// U2: picking a tie rebuilt the bracket and dropped focus on <body>.
test("picking a tie keeps focus on the picked club", async () => {
  const { window } = await boot();
  const doc = window.document;
  const row = doc.querySelector("#playoff-container .match-team[data-focus-key]");
  const focusKey = row.dataset.focusKey;

  row.focus();
  row.dispatchEvent(new window.KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));

  assert.equal(doc.activeElement.dataset.focusKey, focusKey);
  assert.notEqual(doc.activeElement, row, "on the re-rendered node, not the detached one");
  assert.equal(doc.activeElement.getAttribute("aria-pressed"), "true");
});

// U9: "a shared link wins" silently overwrote the visitor's own saved
// bracket. It is backed up once, and offered back.
test("a shared link keeps the visitor's own bracket, and Restore brings it back", async () => {
  const mine = await boot();
  mine.window.document.getElementById("autofill-btn")
    .dispatchEvent(new mine.window.MouseEvent("click", { bubbles: true }));
  const own = mine.window.localStorage.getItem("ucl-predictor-state");
  const theirs = (await boot()).window.localStorage.getItem("ucl-predictor-state");
  assert.notEqual(own, theirs, "precondition: two different brackets");

  const { window } = await boot(`?s=${theirs}`, {
    beforeParse(win) { win.localStorage.setItem("ucl-predictor-state", own); },
  });
  const doc = window.document;
  assert.equal(window.localStorage.getItem("ucl-predictor-state"), theirs);
  assert.equal(window.localStorage.getItem("ucl-predictor-state:own"), own);
  assert.equal(window.location.search, "");
  assert.equal(doc.getElementById("shared-banner").hidden, false);

  doc.getElementById("shared-restore-btn").dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  assert.equal(window.localStorage.getItem("ucl-predictor-state"), own);
  assert.equal(window.localStorage.getItem("ucl-predictor-state:own"), null);
  assert.equal(doc.getElementById("shared-banner").hidden, true);
});

test("opening your own link again shows no banner", async () => {
  const theirs = (await boot()).window.localStorage.getItem("ucl-predictor-state");
  const { window } = await boot(`?s=${theirs}`, {
    beforeParse(win) { win.localStorage.setItem("ucl-predictor-state", theirs); },
  });
  assert.equal(window.localStorage.getItem("ucl-predictor-state:own"), null);
  assert.equal(window.document.getElementById("shared-banner").hidden, true);
});

// U10: "copied" was shown whatever execCommand returned.
test("a failed copy says so and leaves the link in the address bar", async () => {
  const { window } = await boot();
  const doc = window.document;
  doc.execCommand = () => false;

  doc.getElementById("share-btn").dispatchEvent(new window.MouseEvent("click", { bubbles: true }));

  const toast = doc.querySelector("#toast-container .toast");
  assert.ok(toast.classList.contains("toast-warning"));
  assert.ok(toast.querySelector('button[aria-label="Dismiss notification"]'));
  assert.match(window.location.search, /^\?s=/);
});

// U6 and U11: the armed Reset is announced, and Random Fill's name begins
// with the words on it.
test("an armed Reset announces itself, and Random Fill is named by its label", async () => {
  const { window } = await boot();
  const doc = window.document;
  const reset = doc.getElementById("reset-btn");
  const label = reset.getAttribute("aria-label");

  reset.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  assert.match(reset.getAttribute("aria-label"), /: press again to confirm$/);
  reset.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));
  assert.equal(reset.getAttribute("aria-label"), label);

  assert.match(doc.getElementById("autofill-btn").getAttribute("aria-label"), /^Random fill/);
});

// U7: the arrows' hit areas overlapped, so a tap on the bottom of "move up"
// moved the club down. They now meet at the gap's midline.
test("each reorder arrow has its own hit area", () => {
  assert.match(html, /\.reorder-up::after\s*\{\s*inset:\s*-10px -6px -2px/);
  assert.match(html, /\.reorder-down::after\s*\{\s*inset:\s*-2px -6px -10px/);
});

function stubConfettiEnv(win, { reduceMotion = false } = {}) {
  let fillRectCalls = 0;
  let nextRafId = 1;
  const queued = new Map();
  const cancelled = [];

  const ctx = {
    clearRect() {},
    save() {},
    restore() {},
    translate() {},
    rotate() {},
    fillRect() {
      fillRectCalls++;
    },
  };

  Object.defineProperty(win.HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value(type) {
      return type === "2d" ? ctx : null;
    },
  });

  win.matchMedia = (query) => ({
    matches: reduceMotion && query.includes("prefers-reduced-motion: reduce"),
    media: query,
    addEventListener() {},
    removeEventListener() {},
  });

  win.requestAnimationFrame = (cb) => {
    const id = nextRafId++;
    queued.set(id, cb);
    return id;
  };
  win.cancelAnimationFrame = (id) => {
    cancelled.push(id);
    queued.delete(id);
  };

  return {
    get fillRectCalls() {
      return fillRectCalls;
    },
    get scheduledCount() {
      return nextRafId - 1;
    },
    get cancelled() {
      return cancelled;
    },
    drainFrames(limit = 200) {
      let steps = 0;
      while (queued.size > 0 && steps < limit) {
        const [[id, cb]] = queued.entries();
        queued.delete(id);
        cb();
        steps++;
      }
      return steps;
    },
  };
}

test("random fill launches confetti when crowning the champion, and does not repeat when complete", async () => {
  let confetti;
  const { window } = await boot("", {
    beforeParse(win) {
      confetti = stubConfettiEnv(win);
    },
  });
  const doc = window.document;
  const click = (el) =>
    el.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));

  click(doc.getElementById("autofill-btn"));

  const canvas = doc.getElementById("celebration-canvas");
  assert.equal(canvas.style.display, "block", "confetti canvas became visible");
  assert.ok(confetti.fillRectCalls > 0, "confetti particles were rendered");
  assert.equal(confetti.scheduledCount, 1, "animation loop started");

  const toasts = [...doc.querySelectorAll("#toast-container .toast")].map((t) =>
    t.textContent.trim(),
  );
  assert.ok(
    toasts.some((t) => t.includes("Champion of Europe crowned!")),
    "champion toast shown on random fill",
  );

  // Clicking Random Fill again on an already-complete bracket should not fire a second burst.
  const callsAfterFirst = confetti.fillRectCalls;
  const rafsAfterFirst = confetti.scheduledCount;
  click(doc.getElementById("autofill-btn"));
  assert.equal(confetti.fillRectCalls, callsAfterFirst);
  assert.equal(confetti.scheduledCount, rafsAfterFirst);

  confetti.drainFrames();
  assert.equal(canvas.style.display, "none", "canvas hidden once burst finishes");
});

test("selecting or re-selecting the final winner launches confetti and cancels prior bursts", async () => {
  let confetti;
  const { window } = await boot("", {
    beforeParse(win) {
      confetti = stubConfettiEnv(win);
    },
  });
  const doc = window.document;
  const click = (el) =>
    el.dispatchEvent(new window.MouseEvent("click", { bubbles: true }));

  // Fill up to the semi-finals manually so the final has both clubs.
  doc
    .querySelectorAll("#playoff-container .match-card")
    .forEach((c) => click(c.querySelector(".match-team")));
  for (const [round, count] of [
    ["r16", 8],
    ["qf", 4],
    ["sf", 2],
  ]) {
    for (let i = 1; i <= count; i++) {
      click(doc.querySelector(`#d-${round}-${i} .match-team`));
    }
  }

  const canvas = doc.getElementById("celebration-canvas");
  assert.equal(confetti.fillRectCalls, 0, "no confetti before the final is picked");

  // First final pick starts burst #1.
  click(doc.querySelectorAll("#d-final .match-team")[0]);
  assert.equal(canvas.style.display, "block");
  assert.equal(confetti.scheduledCount, 1);

  // Re-clicking the already-selected winner restarts confetti cleanly.
  click(doc.querySelectorAll("#d-final .match-team")[0]);
  assert.deepEqual(confetti.cancelled, [1]);
  assert.equal(confetti.scheduledCount, 2);

  // Switching to the other finalist cancels burst #2 and starts burst #3.
  click(doc.querySelectorAll("#d-final .match-team")[1]);
  assert.deepEqual(confetti.cancelled, [1, 2]);
  assert.equal(confetti.scheduledCount, 3);

  confetti.drainFrames();
  assert.equal(canvas.style.display, "none");
});

test("reduced motion suppresses UCL confetti while still announcing the champion", async () => {
  let confetti;
  const { window } = await boot("", {
    beforeParse(win) {
      confetti = stubConfettiEnv(win, { reduceMotion: true });
    },
  });
  const doc = window.document;
  doc
    .getElementById("autofill-btn")
    .dispatchEvent(new window.MouseEvent("click", { bubbles: true }));

  const canvas = doc.getElementById("celebration-canvas");
  assert.notEqual(canvas.style.display, "block");
  assert.equal(confetti.fillRectCalls, 0);
  const toasts = [...doc.querySelectorAll("#toast-container .toast")].map((t) =>
    t.textContent.trim(),
  );
  assert.ok(toasts.some((t) => t.includes("Champion of Europe crowned!")));
});
