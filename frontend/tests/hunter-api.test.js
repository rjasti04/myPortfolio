import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { useHunterDom, settle, dom, fail, route, container, click } from "./hunter-test-helpers.js";

/* R36 and R44 (.claude/specs/2026-10-03-hunter.md, Revision 2): the shared
   plumbing - busy(), the 422 field mapping, confirmFirst() refusing over the
   step-up dialog, and the label parsers for diff flags and claim reasons. */

useHunterDom();

let api;
let labels;
before(async () => {
  api = await import("../js/hunter/hunter-api.js");
  labels = await import("../js/hunter/hunter-labels.js");
});

describe("busy()", () => {
  it("marks the button busy without disabling it, guards clicks, and restores all of it", async () => {
    const button = api.button("Save");
    container().appendChild(button);
    let clicks = 0;
    button.addEventListener("click", () => {
      clicks += 1;
    });
    let release;
    const pending = api.busy(
      button,
      new Promise((resolve) => {
        release = resolve;
      }),
    );

    assert.equal(button.getAttribute("aria-disabled"), "true");
    assert.equal(button.getAttribute("aria-busy"), "true");
    assert.equal(button.disabled, false, "never disabled, so it keeps focus");
    click(button);
    assert.equal(clicks, 0, "a click while busy is swallowed");

    release("done");
    assert.equal(await pending, "done");
    assert.equal(button.hasAttribute("aria-disabled"), false);
    assert.equal(button.hasAttribute("aria-busy"), false);
    click(button);
    assert.equal(clicks, 1, "the guard is gone");
  });

  it("restores the button when the work throws", async () => {
    const button = api.button("Save");
    container().appendChild(button);
    await assert.rejects(api.busy(button, () => Promise.reject(new Error("boom"))));
    assert.equal(button.hasAttribute("aria-busy"), false);
    assert.equal(button.hasAttribute("aria-disabled"), false);
  });
});

describe("describeError() and a 422", () => {
  it("maps every coded refusal to words, and an unknown code to itself", () => {
    assert.equal(
      api.describeError({ status: 409, detail: "no_master_resume" }),
      "Choose a default resume in Resumes first.",
    );
    assert.equal(api.describeError({ status: 400, detail: "brand_new_code" }), "brand_new_code");
    assert.match(api.describeError({ status: 0 }), /Could not reach/);
  });

  it("marks the named fields aria-invalid and focuses the first, through send()", async () => {
    const form = document.createElement("form");
    const first = api.input("text", { name: "legal_first_name" });
    const phone = api.input("tel", { name: "phone_e164" });
    form.append(api.field("Legal first name", first), api.field("Phone", phone));
    container().appendChild(form);
    route(
      "PUT /api/hunter/profile",
      fail(422, [
        { loc: ["body", "phone_e164"], msg: "Value error, not a phone number" },
        { loc: ["body", "legal_first_name"], msg: "too long" },
      ]),
    );

    const result = await api.send("https://rjasti.com/api/hunter/profile", { method: "PUT", json: {}, form });
    await settle();

    assert.equal(result.ok, false);
    assert.equal(phone.getAttribute("aria-invalid"), "true");
    assert.equal(first.getAttribute("aria-invalid"), "true");
    assert.equal(document.activeElement, phone, "the first bad field takes focus");
    assert.equal(result.message, "Check Phone: Value error, not a phone number.");
  });

  // Weekly audit 20261122-U2: a 422 on a custom select focused its hidden
  // native <select>, which a keyboard user cannot see or leave from.
  it("focuses and marks a custom select's trigger, not its hidden native select", async () => {
    const form = document.createElement("form");
    const mode = api.select(
      [
        ["copilot", "Co-pilot"],
        ["paused", "Paused"],
      ],
      "copilot",
      { name: "apply_mode" },
    );
    const phone = api.input("tel", { name: "phone_e164" });
    form.append(api.field("Apply mode", mode), api.field("Phone", phone));
    container().appendChild(form);
    route(
      "PUT /api/hunter/profile",
      fail(422, [
        { loc: ["body", "apply_mode"], msg: "not allowed" },
        { loc: ["body", "phone_e164"], msg: "bad" },
      ]),
    );

    const result = await api.send("https://rjasti.com/api/hunter/profile", { method: "PUT", json: {}, form });
    await settle();

    const trigger = mode.querySelector(".hunter-select-trigger");
    assert.equal(document.activeElement, trigger, "the visible trigger takes focus");
    assert.equal(trigger.getAttribute("aria-invalid"), "true");
    assert.equal(result.message, "Check Apply mode: not allowed.");
    mode.focus();
    assert.equal(document.activeElement, trigger, "wrap.focus() lands on the trigger too");
  });

  it("escapes a field name before using it as a selector", () => {
    const form = document.createElement("form");
    const odd = api.input("text", { name: 'a"b]' });
    form.appendChild(odd);
    container().appendChild(form);
    assert.doesNotThrow(() =>
      api.describeError({ status: 422, detail: [{ loc: ["body", 'a"b]'], msg: "bad" }] }, form),
    );
    assert.equal(odd.getAttribute("aria-invalid"), "true");
  });
});

describe("confirmFirst()", () => {
  it("refuses without opening while a dialog is open, and opens otherwise", async () => {
    const stepUp = document.createElement("dialog");
    stepUp.setAttribute("open", "");
    document.body.appendChild(stepUp);
    try {
      assert.equal(await api.confirmFirst({ title: "Forget it?", body: "Gone." }), false);
      assert.equal(document.querySelector(".confirm-modal.active"), null);
    } finally {
      stepUp.remove();
    }

    const answer = api.confirmFirst({ title: "I applied?", body: "Mark it.", destructive: false });
    const modal = document.querySelector(".confirm-modal.active");
    assert.ok(modal, "the confirm opened");
    assert.equal(modal.querySelector(".confirm-modal-confirm").classList.contains("is-destructive"), false);
    click(modal.querySelector(".confirm-modal-confirm"));
    assert.equal(await answer, true);
  });

  it("is destructive by default, and dismissConfirm() cancels an open one", async () => {
    const answer = api.confirmFirst({ title: "Delete it?", body: "Gone." });
    const modal = document.querySelector(".confirm-modal.active");
    assert.equal(modal.querySelector(".confirm-modal-confirm").classList.contains("is-destructive"), true);
    api.dismissConfirm();
    assert.equal(await answer, false);
    assert.equal(document.querySelector(".confirm-modal.active"), null);
    assert.equal(dom.window.document.body.contains(modal), true);
  });
});

describe("label parsers", () => {
  it("flagLabel() names the kind and keeps the token as plain text", () => {
    assert.equal(labels.flagLabel("number:40%"), "New number: 40%");
    assert.equal(labels.flagLabel("scope_verb:led"), "New scope verb: led");
    assert.equal(labels.flagLabel("technology:<b>Kafka</b>"), "New technology: <b>Kafka</b>");
    assert.equal(labels.flagLabel("technology:c:\\path"), "New technology: c:\\path", "split on the first colon only");
    assert.equal(labels.flagLabel("inferred"), "Inferred");
  });

  it("claimReasons() reads combined reasons by known kind", () => {
    assert.deepEqual(labels.claimReasons("new_number_scope_verb;not_in_source"), [
      "New number",
      "New scope verb",
      "Not supported by your resume",
    ]);
    assert.deepEqual(labels.claimReasons("new_number_scope_verb_technology"), [
      "New number",
      "New scope verb",
      "New technology",
    ]);
    assert.deepEqual(labels.claimReasons("new_scope_verb"), ["New scope verb"]);
    assert.deepEqual(labels.claimReasons("no_source"), ["No source in your resume"]);
    assert.deepEqual(labels.claimReasons("new_skill_placement_technology;cross_section_source"), [
      "Only in your skills list",
      "New technology",
      "Cites a different job or project",
    ]);
    assert.equal(labels.fallbackReasonLabel("model_failed"), "the AI model could not write a draft");
    assert.deepEqual(labels.claimReasons("skill_not_in_master"), ["Skill not in master"]);
    assert.deepEqual(labels.claimReasons(""), []);
  });

  it("label() falls back to humanize for an unknown value", () => {
    assert.equal(labels.label(labels.MAIL_PROVIDERS, "gmail_oauth"), "Gmail");
    assert.equal(labels.label(labels.MAIL_STATES, "pending"), "Setup not finished");
    assert.equal(labels.label(labels.STATUSES, "brand_new_state"), "Brand new state");
    assert.equal(labels.oauthReasonLabel("no_refresh_token").length > 0, true);
  });
});

/* .claude/specs/2026-10-27-hunter-autonomy-and-site-theme.md R15: the one
   inline-validation helper, driven by each control's own constraints. */
describe("inline validation (R15)", () => {
  const fire = (node, kind = "input") => node.dispatchEvent(new dom.window.Event(kind, { bubbles: true }));

  it("words each constraint the control carries, and passes an empty optional field", () => {
    const cases = [
      [api.input("number", { min: 15, max: 1440, value: "1" }), "Must be at least 15."],
      [api.input("number", { min: 0, max: 50, value: "51" }), "Must be at most 50."],
      [api.input("number", { min: 0, max: 50, value: "2.5" }), "Use a whole number."],
      [api.input("number", { min: 0, max: 60, step: 0.5, value: "2.25" }), "Use steps of 0.5."],
      [api.input("number", { min: 0, max: 60, step: 0.5, value: "2.5" }), ""],
      [api.input("email", { value: "not-an-address" }), "Enter a full email address."],
      [api.input("url", { value: "example" }), "Enter a full web address, including its scheme."],
      [api.input("text", { maxlength: 3, value: "abcd" }), "Use at most 3 characters."],
      [api.input("text", { minlength: 3, value: "ab" }), "Use at least 3 characters."],
      [api.input("text", { pattern: "[A-Z]{2}", title: "Two capital letters.", value: "u" }), "Two capital letters."],
      [api.input("text", { required: true, value: "" }), "This field is required."],
      [api.input("number", { min: 15, value: "" }), ""],
    ];
    for (const [control, expected] of cases) assert.equal(api.constraintMessage(control), expected, control.outerHTML);
  });

  it("marks, describes and clears a field() control on input, and leaves a hint in place", () => {
    const form = document.createElement("form");
    const control = api.input("text", { name: "title", required: true, value: "x" });
    form.appendChild(api.field("Title", control, { hint: "A short title." }));
    container().appendChild(form);
    const hintId = `${control.id}-hint`;
    control.value = "";
    fire(control);
    assert.equal(control.getAttribute("aria-invalid"), "true");
    assert.deepEqual(control.getAttribute("aria-describedby").split(" "), [hintId, `${control.id}-error`]);
    assert.equal(document.getElementById(`${control.id}-error`).textContent, "This field is required.");
    control.value = "Back";
    fire(control);
    assert.equal(control.hasAttribute("aria-invalid"), false);
    assert.equal(control.getAttribute("aria-describedby"), hintId);
    assert.equal(document.getElementById(`${control.id}-error`), null);
  });

  it("validateForm() returns and focuses the first invalid control, and leaves a 422 marking alone", () => {
    const form = document.createElement("form");
    const ok = api.input("number", { name: "a", min: 1, value: "5" });
    const bad = api.input("number", { name: "b", min: 1, value: "0" });
    const marked = api.input("text", { name: "c", value: "fine" });
    form.append(api.field("A", ok), api.field("B", bad), api.field("C", marked));
    container().appendChild(form);
    marked.setAttribute("aria-invalid", "true");
    assert.equal(api.validateForm(form), bad);
    assert.equal(document.activeElement, bad);
    assert.equal(marked.getAttribute("aria-invalid"), "true", "only its own marking is cleared");
    bad.value = "2";
    assert.equal(api.validateForm(form), null);
  });
});

/* R14: every Hunter dropdown or popover is opaque - an opaque surface token,
   no backdrop blur. */
describe("opaque Hunter dropdowns (R14)", () => {
  const css = readFileSync(new URL("../hunter.css", import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map((match) => [match[1].trim(), match[2]]);

  it("gives every menu, popover and listbox rule no backdrop-filter but none", () => {
    const dropdowns = rules.filter(([selector]) => /menu|popover|listbox|dropdown|multi/.test(selector));
    assert.ok(dropdowns.length >= 4);
    for (const [selector, body] of dropdowns) {
      for (const match of body.matchAll(/backdrop-filter:\s*([^;]+);/g)) {
        assert.equal(match[1].trim(), "none", selector);
      }
    }
  });

  it("paints each dropdown container with the opaque --glass-solid", () => {
    for (const name of [".hunter-select-menu", ".hunter-section-menu", ".nav-user-dropdown-container"]) {
      const rule = rules.find(([selector, body]) => selector === name && /background:/.test(body));
      assert.ok(rule, name);
      assert.match(rule[1], /background:\s*var\(--glass-solid\);/, name);
    }
    const styles = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
    assert.match(styles, /--glass-solid:\s*#fff;/, "an opaque light value");
    assert.match(styles, /--glass-solid:\s*#0f172a;/, "an opaque dark-theme value");
  });

  it("builds the multi-select popover on .hunter-select-menu, so it is opaque too", () => {
    const box = api.multiSelect([{ label: "A", options: [["x", "X"]] }], []);
    assert.ok(box.querySelector(".hunter-multi-menu").classList.contains("hunter-select-menu"));
  });
});

describe("select() and multiSelect() document listeners", () => {
  // Counts live pointerdown listeners on document by wrapping add/remove.
  function trackPointerdown() {
    const live = new Set();
    const add = document.addEventListener;
    const remove = document.removeEventListener;
    document.addEventListener = function (type, listener, options) {
      if (type === "pointerdown") live.add(listener);
      return add.call(this, type, listener, options);
    };
    document.removeEventListener = function (type, listener, options) {
      if (type === "pointerdown") live.delete(listener);
      return remove.call(this, type, listener, options);
    };
    return {
      live,
      restore: () => {
        document.addEventListener = add;
        document.removeEventListener = remove;
      },
    };
  }

  it("listen on document only while a menu is open, so re-renders do not pile listeners up", () => {
    const tracker = trackPointerdown();
    try {
      const host = container();
      const widgets = [];
      for (let i = 0; i < 5; i += 1) {
        widgets.push(
          api.select(
            [
              ["a", "A"],
              ["b", "B"],
            ],
            "a",
          ),
        );
        widgets.push(api.multiSelect([{ label: "G", options: [["x", "X"]] }], []));
      }
      host.append(...widgets);
      assert.equal(tracker.live.size, 0, "building widgets adds no document listener");

      for (const wrap of [widgets[0], widgets[1]]) {
        click(wrap.querySelector(".hunter-select-trigger"));
        assert.equal(tracker.live.size, 1, "an open menu listens for the outside click");
        document.body.dispatchEvent(new window.Event("pointerdown", { bubbles: true }));
        assert.ok(wrap.querySelector('[role="listbox"], .hunter-select-menu').hidden, "the outside click closes it");
        assert.equal(tracker.live.size, 0, "closing removes the listener");
      }
      host.remove();
    } finally {
      tracker.restore();
    }
  });
});

describe("select() inside field() (weekly audit 20261122-U1)", () => {
  it("names the trigger by the field's label, then its value - never the hidden select", () => {
    const wrap = api.select(
      [
        ["a", "Alpha"],
        ["b", "Beta"],
      ],
      "b",
      { name: "pick" },
    );
    container().append(api.field("Favourite letter", wrap));
    const trigger = wrap.querySelector(".hunter-select-trigger");
    const native = wrap.querySelector("select");

    const ids = trigger.getAttribute("aria-labelledby").split(" ");
    assert.equal(ids.includes(native.id), false, "the aria-hidden native select names nothing");
    assert.deepEqual(
      ids.map((id) => document.getElementById(id)?.textContent.trim()),
      ["Favourite letter", "Beta"],
    );
  });
});

describe("select() from the keyboard (WCAG 2.2 SC 2.1.1)", () => {
  const key = (node, name) =>
    node.dispatchEvent(new window.KeyboardEvent("keydown", { key: name, bubbles: true, cancelable: true }));

  for (const name of ["Enter", " "]) {
    it(`chooses the focused option with ${name === " " ? "Space" : name}`, () => {
      const wrap = api.select(
        [
          ["a", "Alpha"],
          ["b", "Beta"],
        ],
        "a",
      );
      container().append(wrap);
      let changes = 0;
      wrap.addEventListener("change", () => {
        changes += 1;
      });
      const trigger = wrap.querySelector(".hunter-select-trigger");

      key(trigger, "ArrowDown");
      const menu = wrap.querySelector(".hunter-select-menu");
      assert.equal(menu.hidden, false, "the menu opens");
      key(document.activeElement, "ArrowDown");
      assert.equal(document.activeElement.dataset.value, "b");
      key(document.activeElement, name);

      assert.equal(wrap.querySelector("select").value, "b", "the focused option is chosen");
      assert.equal(changes, 1, "exactly one change event reaches the wrapper");
      assert.equal(menu.hidden, true, "the menu closes");
      assert.equal(document.activeElement, trigger, "focus returns to the trigger");
      wrap.remove();
    });
  }
});

describe("select() wrapper listeners", () => {
  it("see a change once, and still see the native select's non-bubbling events", () => {
    const wrap = api.select(
      [
        ["a", "Alpha"],
        ["b", "Beta"],
      ],
      "a",
    );
    container().append(wrap);
    const native = wrap.querySelector("select");
    let changes = 0;
    let blurs = 0;
    const onBlur = () => {
      blurs += 1;
    };
    wrap.addEventListener("change", () => {
      changes += 1;
    });
    wrap.addEventListener("blur", onBlur);

    native.dispatchEvent(new window.Event("change", { bubbles: true }));
    assert.equal(changes, 1, "a bubbling change reaches the wrapper once");

    native.dispatchEvent(new window.Event("blur"));
    assert.equal(blurs, 1, "a non-bubbling event on the native select is forwarded");

    wrap.removeEventListener("blur", onBlur);
    native.dispatchEvent(new window.Event("blur"));
    assert.equal(blurs, 1, "removing the listener removes its forward too");

    let captured = 0;
    wrap.addEventListener(
      "blur",
      () => {
        captured += 1;
      },
      { capture: true },
    );
    native.dispatchEvent(new window.Event("blur"));
    assert.equal(captured, 1, "a capture listener sees the event once, not again through a forward");

    let onceBlurs = 0;
    wrap.addEventListener(
      "blur",
      () => {
        onceBlurs += 1;
      },
      { once: true },
    );
    native.dispatchEvent(new window.Event("blur"));
    native.dispatchEvent(new window.Event("blur"));
    assert.equal(onceBlurs, 1, "a once listener still runs only once through its forward");
    wrap.remove();
  });
});

describe("guardInvalidSubmits() (R15, every Hunter form)", () => {
  function form({ self = false } = {}) {
    const f = document.createElement("form");
    if (self) f.dataset.validates = "self";
    const input = api.input("number", { name: "n", value: "1", min: 5, max: 10 });
    f.append(api.field("N", input));
    document.body.append(f);
    let submitted = 0;
    f.addEventListener("submit", (event) => {
      event.preventDefault();
      submitted += 1;
    });
    return { f, input, count: () => submitted };
  }

  before(() => api.guardInvalidSubmits(document));

  it("stops an invalid form before its own handler, focusing the field", () => {
    const { f, input, count } = form();
    f.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    assert.equal(count(), 0);
    assert.equal(document.activeElement, input);
    assert.equal(input.getAttribute("aria-invalid"), "true");
    f.remove();
  });

  it("lets a valid form through", () => {
    const { f, input, count } = form();
    input.value = "7";
    f.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    assert.equal(count(), 1);
    f.remove();
  });

  it("leaves a form that validates itself to its own handler", () => {
    const { f, count } = form({ self: true });
    f.dispatchEvent(new window.Event("submit", { bubbles: true, cancelable: true }));
    assert.equal(count(), 1);
    f.remove();
  });
});

describe("Autonomous in the automation panel (R13)", () => {
  it("counts as an auto mode, and the terms name its exception", async () => {
    const automation = await import("../js/hunter/hunter-automation.js");
    assert.equal(automation.isAutoMode("autonomous"), true);
    const source = readFileSync(new URL("../js/hunter/hunter-automation.js", import.meta.url), "utf8");
    assert.match(source, /Autonomous is the one exception/);
  });
});
