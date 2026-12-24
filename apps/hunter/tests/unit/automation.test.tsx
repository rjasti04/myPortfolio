import { within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { automationStatus, NOW, portalVendor, profile } from "../stand-in";
import { screen, settle, status, waitFor } from "./page";
import {
  ASKS,
  bodyOf,
  DISCOVERY,
  GRANT,
  inTurn,
  NO_WORKER,
  openProfile,
  part,
  PROFILE,
  SAVE,
  STATUS,
  STEP_UP,
  stepUp,
  terms,
} from "./profile-page";

/* R35: How Hunter works, ported from `frontend/js/hunter/hunter-automation.js`, the modes of
   `hunter-profile.js`, and `frontend/tests/hunter-automation.test.js`. */

const ALL_MODES = ["copilot", "review_each", "review_documents", "auto_strong", "auto_all", "autonomous", "paused"];
const PAUSE = "POST /hunter/automation/pause";
const RESUME = "POST /hunter/automation/resume";
const CONFIRM = "POST /hunter/automation/confirm";

const how = () => part("How Hunter works");
const radio = (name: string | RegExp) => screen.getByRole("radio", { name });

/** Profile on a server whose worker runs, with every mode offered. */
function openOn(own: Parameters<typeof profile>[0] = {}, state: unknown = automationStatus(), answers = {}) {
  return openProfile({
    [PROFILE]: profile({ available_modes: ALL_MODES, ...own }),
    [STATUS]: state,
    ...answers,
  });
}

async function passStepUp(user: UserEvent) {
  const password = await screen.findByLabelText("Password");
  await user.type(password, "pw");
  await user.click(stepUp().getByRole("button", { name: "Confirm" }));
}

describe("the automatic modes", () => {
  it("stay disabled under “Coming later” without the worker, and the worker's state says so in words", async () => {
    await openProfile({ [PROFILE]: profile(), [STATUS]: NO_WORKER });
    for (const name of [/^Auto \(strong fits\)/, /^Auto \(everything\)/]) expect(radio(name)).toBeDisabled();
    expect(screen.getByRole("group", { name: "Coming later (Phase 2)" })).toBeVisible();
    expect(how().getByText("Automatic submission not available")).toBeVisible();
    expect(
      how().getByText(
        "This server does not submit applications automatically yet. Hunter prepares them and you submit.",
      ),
    ).toBeVisible();
  });

  it("stay unavailable when the status cannot be read, and the rest of the page still works", async () => {
    await openOn({}, status(500));
    expect(screen.getByRole("group", { name: "Coming later (Phase 2)" })).toBeVisible();
    expect(radio(/^Auto \(strong fits\)/)).toBeDisabled();
    expect(radio(/^Autonomous/)).toBeDisabled();
    expect(how().getByText("Automatic submission not available")).toBeVisible();
    expect(screen.getByLabelText("City")).toHaveValue("Austin");
  });

  it("can be chosen with the worker on: the terms first, then the step-up, then the save", async () => {
    const turnedOn = profile({
      available_modes: ALL_MODES,
      apply_mode: "auto_strong",
      auto_mode_confirmed_at: "2026-12-23T09:00:00Z",
      warmup_remaining: 5,
    });
    const { user, to, routes } = await openOn({}, automationStatus(), {
      [SAVE]: inTurn(ASKS, turnedOn),
      [STEP_UP]: GRANT,
    });
    expect(screen.queryByRole("group", { name: "Coming later (Phase 2)" })).toBeNull();
    const strong = radio(/^Auto \(strong fits\)/);
    expect(strong).toBeEnabled();
    expect(screen.queryByText("Phase 2")).toBeNull();

    await user.click(strong);
    const dialog = terms();
    expect(dialog.getByText("Auto (strong fits): Submits strong matches without asking.")).toBeVisible();
    expect(dialog.getAllByRole("listitem")).toHaveLength(6);
    expect(to(SAVE)).toHaveLength(0);

    // Without the box ticked nothing goes.
    await user.click(dialog.getByRole("button", { name: "Continue" }));
    const box = dialog.getByRole("checkbox", {
      name: "I have read these terms and want Hunter to submit applications for me.",
    });
    expect(box).toHaveAttribute("aria-invalid", "true");
    expect(dialog.getByRole("alert")).toHaveTextContent("Tick the box to accept the terms of automatic submission.");
    expect(to(SAVE)).toHaveLength(0);

    routes[STATUS] = automationStatus({ effective_mode: "auto_strong", warmup_remaining: 5 });
    await user.click(box);
    await user.click(dialog.getByRole("button", { name: "Continue" }));
    await passStepUp(user);

    expect(await screen.findByText("Profile saved. Mode: Auto (strong fits).")).toBeVisible();
    const saves = to(SAVE);
    expect(saves).toHaveLength(2);
    expect(bodyOf(saves, 1)).toMatchObject({ apply_mode: "auto_strong", automation_terms_ack: true });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await how().findByText(/next 5 automatic submissions wait for your approval/)).toBeVisible();
    await waitFor(() => expect(radio(/^Auto \(strong fits\)/)).toHaveFocus());
  });

  it("puts the saved mode back when the terms are cancelled, and sends nothing", async () => {
    const { user, to } = await openOn();
    await user.click(radio(/^Auto \(everything\)/));
    await user.click(terms().getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(radio("Copilot")).toBeChecked();
    expect(await screen.findByText("Automatic submission was not turned on.")).toBeVisible();
    expect(to(SAVE)).toHaveLength(0);
    expect(screen.queryByText(/You have unsaved changes/)).toBeNull();
  });

  it("says nothing was saved when the step-up is cancelled, and puts the saved mode back", async () => {
    const { user, to } = await openOn({}, automationStatus(), { [SAVE]: ASKS });
    await user.click(radio(/^Auto \(strong fits\)/));
    await user.click(terms().getByRole("checkbox"));
    await user.click(terms().getByRole("button", { name: "Continue" }));
    await user.click(await stepUp().findByRole("button", { name: "Cancel" }));

    expect(await screen.findByText("Nothing was saved: the confirmation was cancelled.")).toBeVisible();
    expect(to(SAVE)).toHaveLength(1);
    expect(radio("Copilot")).toBeChecked();
  });

  it.each([
    ["terms_not_acknowledged", /Tick the box/],
    ["profile_incomplete", /Finish your profile/],
    ["no_active_resume", /default resume/],
  ])("says a refusal (%s) in words, and puts the saved mode back", async (code, text) => {
    const { user } = await openOn({}, automationStatus(), { [SAVE]: status(422, code) });
    await user.click(radio(/^Auto \(strong fits\)/));
    await user.click(terms().getByRole("checkbox"));
    await user.click(terms().getByRole("button", { name: "Continue" }));
    expect(await screen.findByRole("alert")).toHaveTextContent(text);
    expect(radio("Copilot")).toBeChecked();
  });

  it("marks the pace field a 422 names", async () => {
    const { user } = await openOn({}, automationStatus(), {
      [SAVE]: status(422, [{ loc: ["body", "pace_max_per_day"], msg: "Input should be less than or equal to 25" }]),
    });
    await user.click(screen.getByRole("button", { name: "Save profile" }));
    const control = screen.getByLabelText("Applications per day");
    await waitFor(() => expect(control).toHaveAttribute("aria-invalid", "true"));
    expect(screen.getByText("Check Applications per day: Input should be less than or equal to 25.")).toBeVisible();
  });

  it("asks for the terms again when moving to Autonomous from another automatic mode, and Cancel keeps the saved one", async () => {
    const { user, to } = await openOn(
      { apply_mode: "auto_strong", auto_mode_confirmed_at: "2026-12-20T12:00:00Z" },
      automationStatus({ effective_mode: "auto_strong" }),
    );
    const autonomous = radio(/^Autonomous \(even unconfirmed claims\)/);
    expect(autonomous).toBeEnabled();
    await user.click(autonomous);
    expect(terms().getByText(/^Autonomous \(even unconfirmed claims\): /)).toBeVisible();
    await user.click(terms().getByRole("button", { name: "Cancel" }));
    expect(to(SAVE)).toHaveLength(0);
    expect(radio(/^Auto \(strong fits\)/)).toBeChecked();
  });

  it("does not ask again between Auto modes other than Autonomous", async () => {
    const { user, to } = await openOn(
      { apply_mode: "auto_strong", auto_mode_confirmed_at: "2026-12-20T12:00:00Z" },
      automationStatus(),
      { [SAVE]: profile({ available_modes: ALL_MODES, apply_mode: "auto_all" }) },
    );
    await user.click(radio(/^Auto \(everything\)/));
    expect(screen.queryByRole("dialog")).toBeNull();
    await user.click(screen.getByRole("button", { name: "Save profile" }));
    await screen.findByText("Profile saved. Mode: Auto (everything).");
    expect(bodyOf(to(SAVE))).not.toHaveProperty("automation_terms_ack");
  });
});

describe("the worker, the consent, a pause", () => {
  it("shows the worker and the consent with its expiry, and “Confirm again” asks the terms and a step-up", async () => {
    const { user, to } = await openOn(
      { apply_mode: "auto_all", auto_mode_confirmed_at: "2026-11-25T12:00:00Z" },
      automationStatus({
        consent_state: "expiring",
        consent_expires_at: "2026-12-26T12:00:00Z",
        effective_mode: "auto_all",
      }),
      { [CONFIRM]: inTurn(ASKS, automationStatus()), [STEP_UP]: GRANT },
    );
    expect(how().getByText("Worker online")).toBeVisible();
    expect(how().getByText("Consent expiring soon")).toBeVisible();
    expect(how().getByText(/^Expires /)).toBeVisible();

    await user.click(how().getByRole("button", { name: "Confirm again" }));
    const dialog = terms("Confirm automatic submission again");
    await user.click(dialog.getByRole("checkbox"));
    await user.click(dialog.getByRole("button", { name: "Confirm" }));
    await passStepUp(user);

    expect(await screen.findByText("Consent to automatic submission confirmed for another 30 days.")).toBeVisible();
    expect(to(CONFIRM)).toHaveLength(2);
    expect(bodyOf(to(CONFIRM), 1)).toEqual({ automation_terms_ack: true });
    await waitFor(() => expect(screen.getByRole("heading", { name: "Automatic submission" })).toHaveFocus());
  });

  it("says when the worker was last seen, and a consent that has run out", async () => {
    await openOn(
      { apply_mode: "auto_all" },
      automationStatus({ worker_online: false, consent_state: "expired", consent_expires_at: "2026-12-01T12:00:00Z" }),
    );
    expect(how().getByText("Worker offline")).toBeVisible();
    expect(how().getByText(/^Last seen /)).toBeVisible();
    expect(how().getByText("Consent expired")).toBeVisible();
    expect(how().getByText(/^Expired /)).toBeVisible();
  });

  it("offers “Pause everything” outside Copilot, with no step-up", async () => {
    const { user, to } = await openOn({ apply_mode: "review_each" }, automationStatus(), {
      [PAUSE]: automationStatus({ paused_at: "2026-12-23T08:00:00Z", paused_reason: "user" }),
    });
    await user.click(how().getByRole("button", { name: "Pause everything" }));

    expect(await screen.findByText("Hunter is paused. Nothing is submitted until you resume.")).toBeVisible();
    expect(to(PAUSE)).toHaveLength(1);
    expect(to(STEP_UP)).toHaveLength(0);
    expect(how().getByText(/^Paused since .+: you paused Hunter\.$/)).toBeVisible();
    expect(how().queryByRole("button", { name: "Pause everything" })).toBeNull();
  });

  it("offers no “Pause everything” in Copilot", async () => {
    await openOn();
    expect(how().queryByRole("button", { name: "Pause everything" })).toBeNull();
  });

  it("says why Hunter is paused in words, and Resume goes behind a step-up", async () => {
    const { user, to } = await openOn(
      { apply_mode: "auto_strong", auto_mode_confirmed_at: "2026-12-01T12:00:00Z" },
      automationStatus({ paused_at: "2026-12-22T12:00:00Z", paused_reason: "auto_anomaly" }),
      { [RESUME]: inTurn(ASKS, automationStatus()), [STEP_UP]: GRANT },
    );
    expect(how().getByText(/several automatic submissions in a row went wrong/)).toBeVisible();
    expect(how().queryByText(/auto_anomaly/)).toBeNull();
    expect(screen.queryByRole("alert")).toBeNull();

    await user.click(how().getByRole("button", { name: "Resume" }));
    await passStepUp(user);
    expect(await screen.findByText("Hunter resumed.")).toBeVisible();
    expect(to(RESUME)).toHaveLength(2);
    expect(how().queryByText(/^Paused since/)).toBeNull();
  });

  it("offers no Resume for a pause the account's lifecycle set", async () => {
    await openOn({}, automationStatus({ paused_at: "2026-12-22T12:00:00Z", paused_reason: "account_inactive" }));
    expect(how().getByText(/lost its staff role/)).toBeVisible();
    expect(how().queryByRole("button", { name: "Resume" })).toBeNull();
  });

  it("resumes nothing when the step-up is cancelled, and says so", async () => {
    const { user, to } = await openOn(
      {},
      automationStatus({ paused_at: "2026-12-22T12:00:00Z", paused_reason: "user" }),
      { [RESUME]: ASKS },
    );
    await user.click(how().getByRole("button", { name: "Resume" }));
    await user.click(await stepUp().findByRole("button", { name: "Cancel" }));
    expect(await how().findByText("Nothing changed: the confirmation was cancelled.")).toBeVisible();
    expect(to(RESUME)).toHaveLength(1);
  });

  it("says why a change failed beside it", async () => {
    const { user } = await openOn({ apply_mode: "review_each" }, automationStatus(), { [PAUSE]: status(500) });
    await user.click(how().getByRole("button", { name: "Pause everything" }));
    expect(await how().findByRole("alert")).toHaveTextContent("Something went wrong. Try again.");
  });
});

describe("the pace preview", () => {
  it("shows the next slot and today's count", async () => {
    await openOn();
    const preview = within(document.getElementById("pace-preview") as HTMLElement);
    expect(preview.getByText(/^Next submission slot: /)).toBeVisible();
    expect(preview.getByText("Submitted automatically today: 2 of 5.")).toBeVisible();
    expect(preview.getByText("This preview uses your saved settings. Save to update it.")).toBeVisible();
  });

  it("says when no slot is open", async () => {
    await openOn({}, automationStatus({ next_slot: null, clicks_today: 5 }));
    expect(screen.getByText("No submission slot is open under these settings.")).toBeVisible();
  });
});

describe("what Autonomous mode still leaves for the user", () => {
  const later = (days: number) => new Date(NOW + days * 86_400_000).toISOString();
  const match = (patch = {}) => ({
    items: [],
    employer_match: { enabled: true, matched_7d: 4, pending: 2, late: 1, unmatched: 3, ...patch },
    known_boards: [],
    search_api: null,
  });
  const autonomous = { apply_mode: "autonomous", auto_mode_confirmed_at: "2026-12-20T12:00:00Z" };
  const waits = () => screen.queryByRole("list", { name: "Still waiting for you" });

  it("lists the employer match's counts and each portal without Autonomous accounts", async () => {
    const vendors = [
      portalVendor(),
      portalVendor({ vendor: "icims", label: "iCIMS", autonomous_enabled: true, autonomous_expires_at: later(-2) }),
      portalVendor({
        vendor: "taleo",
        label: "Oracle Taleo",
        autonomous_enabled: true,
        autonomous_expires_at: later(10),
      }),
      portalVendor({ vendor: "oracle", label: "Oracle Recruiting Cloud", enabled: false, available: false }),
      portalVendor({ vendor: "mygreenhouse", label: "MyGreenhouse", applies: false, autonomous_consent_text: "" }),
    ];
    await openOn(autonomous, automationStatus({ effective_mode: "autonomous", portal_vendors: vendors }), {
      [DISCOVERY]: match(),
    });
    await waitFor(() => expect(waits()).not.toBeNull());
    expect(
      within(waits() as HTMLElement)
        .getAllByRole("listitem")
        .map(({ textContent }) => textContent),
    ).toEqual([
      "3 LinkedIn/Indeed jobs Hunter could not find on an employer site.",
      "1 found on the employer site but already tailored for LinkedIn.",
      "4 matched this week.",
      "Workday: Autonomous accounts are off, so its jobs wait for your approval.",
      "iCIMS: your consent to Autonomous accounts has lapsed. Confirm it again in Vault.",
    ]);
  });

  it("drops the counts of nothing, and the list when nothing waits", async () => {
    await openOn(autonomous, automationStatus(), { [DISCOVERY]: match({ matched_7d: 0, late: 0, unmatched: 1 }) });
    await waitFor(() => expect(waits()).not.toBeNull());
    expect(within(waits() as HTMLElement).getAllByRole("listitem")).toHaveLength(1);
  });

  it("is not there when nothing waits", async () => {
    const { to } = await openOn(autonomous, automationStatus(), {
      [DISCOVERY]: match({ matched_7d: 0, late: 0, unmatched: 0 }),
    });
    await waitFor(() => expect(to(DISCOVERY)).toHaveLength(1));
    await settle();
    expect(waits()).toBeNull();
  });

  it("is not there when the discovery status fails", async () => {
    const { to } = await openOn(autonomous, automationStatus(), { [DISCOVERY]: status(500) });
    await waitFor(() => expect(to(DISCOVERY)).toHaveLength(1));
    await settle();
    expect(waits()).toBeNull();
    expect(screen.getByRole("heading", { name: "Automatic submission" })).toBeVisible();
  });

  it("is not there, and the discovery status not asked, outside Autonomous", async () => {
    const { to } = await openOn({}, automationStatus({ portal_vendors: [portalVendor()] }), { [DISCOVERY]: match() });
    await settle();
    expect(waits()).toBeNull();
    expect(to(DISCOVERY)).toHaveLength(0);
  });
});
