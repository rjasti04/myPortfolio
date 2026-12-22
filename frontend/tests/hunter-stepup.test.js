import { describe, it, before } from "node:test";
import assert from "node:assert/strict";
import { useHunterDom, settle, ok, fail, find, route, click, submit } from "./hunter-test-helpers.js";

/* The step-up dialog (hunter-stepup.js): a confirmation that is on its way
   cannot be cancelled, so no grant is minted behind a "Nothing changed". */

useHunterDom();

let stepUp;
before(async () => {
  ({ stepUp } = await import("../js/hunter/hunter-stepup.js"));
});

const dialog = () => document.getElementById("hunter-stepup");
const GRANT = ok({ granted: true, expires_in: 300 });

function pending() {
  let release;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  return { gate, release };
}

describe("the step-up dialog", () => {
  it("resolves once the password is accepted", async () => {
    route("POST /api/hunter/step-up", GRANT);
    const done = stepUp({ is_totp_enabled: false });
    dialog().querySelector("#hunter-stepup-password").value = "pw";
    submit(dialog().querySelector("form"));
    await done;
    assert.equal(dialog(), null);
    assert.equal(find("POST", "/api/hunter/step-up").length, 1);
  });

  it("rejects when cancelled before confirming", async () => {
    const done = stepUp({ is_totp_enabled: false });
    click([...dialog().querySelectorAll("button")].find((node) => node.textContent.includes("Cancel")));
    await assert.rejects(done, (error) => error.name === "StepUpCancelled" || /cancel/i.test(String(error.message)));
    assert.equal(dialog(), null);
  });

  it("ignores Cancel and Escape while the confirmation is in flight, then closes granted", async () => {
    const { gate, release } = pending();
    route("POST /api/hunter/step-up", () => gate.then(() => GRANT));
    let outcome = "pending";
    const done = stepUp({ is_totp_enabled: false }).then(
      () => {
        outcome = "granted";
      },
      () => {
        outcome = "cancelled";
      },
    );
    dialog().querySelector("#hunter-stepup-password").value = "pw";
    submit(dialog().querySelector("form"));
    await settle();

    click([...dialog().querySelectorAll("button")].find((node) => node.textContent.includes("Cancel")));
    dialog().dispatchEvent(new window.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await settle();
    assert.ok(dialog(), "the dialog stays while the request is out");
    assert.equal(outcome, "pending");

    release();
    await done;
    assert.equal(outcome, "granted", "the grant the server minted is the one the caller uses");
    assert.equal(dialog(), null);
  });

  it("lets Cancel work again after a refused confirmation", async () => {
    route("POST /api/hunter/step-up", fail(400, "invalid_credentials"));
    const done = stepUp({ is_totp_enabled: false });
    dialog().querySelector("#hunter-stepup-password").value = "wrong";
    submit(dialog().querySelector("form"));
    await settle();
    assert.match(dialog().querySelector('[role="alert"]').textContent, /not accepted/);
    click([...dialog().querySelectorAll("button")].find((node) => node.textContent.includes("Cancel")));
    await assert.rejects(done);
    assert.equal(dialog(), null);
  });
});
