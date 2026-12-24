import { describe, expect, it } from "vitest";
import {
  automationParts,
  consentDate,
  consentOf,
  consentText,
  DONE,
  lastSeen,
  modeChoices,
  needsTerms,
  pacePreview,
  pauseOf,
  pausedText,
  portalConsentState,
  termsButton,
  termsMode,
  termsTitle,
  waitingList,
  workerState,
  workerText,
} from "@/domain/automation";
import { automationStatus, NOW, portalVendor, profile } from "../stand-in";

/** Ported from the old page's cases (`frontend/tests/hunter-automation.test.js`, `hunter-profile.test.js`), as words and choices. */
describe("the modes", () => {
  it("offers the Phase 1 modes, and shows the automatic ones disabled under Phase 2 while the worker is off", () => {
    const { now, later } = modeChoices(["copilot", "review_each", "review_documents", "paused"], false);
    expect(now.map(({ mode, isDisabled, mark }) => [mode, isDisabled, mark])).toEqual([
      ["copilot", false, null],
      ["review_each", false, null],
      ["review_documents", false, null],
      ["paused", false, null],
    ]);
    expect(later.map(({ mode, isDisabled, mark }) => [mode, isDisabled, mark])).toEqual([
      ["auto_strong", true, "Phase 2"],
      ["auto_all", true, "Phase 2"],
      ["autonomous", true, "Phase 2"],
    ]);
    expect(later[2]?.label).toBe("Autonomous (even unconfirmed claims)");
  });

  it("puts every mode in one group with the worker on, and marks a mode this server does not offer", () => {
    const { now, later } = modeChoices(["copilot", "auto_all"], true);
    expect(later).toEqual([]);
    expect(now.map(({ mode }) => mode)).toEqual([
      "copilot",
      "review_each",
      "review_documents",
      "auto_strong",
      "auto_all",
      "autonomous",
      "paused",
    ]);
    const of = (mode: string) => now.find((choice) => choice.mode === mode);
    expect(of("auto_all")).toMatchObject({ isDisabled: false, mark: null });
    // As the old page did, it lets the worker decide for the automatic ones, and says the server may refuse.
    expect(of("auto_strong")).toMatchObject({ isDisabled: false, mark: "Unavailable" });
    expect(of("review_each")).toMatchObject({ isDisabled: true, mark: "Unavailable" });
  });

  it("asks for the terms on the way into an automatic mode, and again on the way into Autonomous", () => {
    expect(needsTerms("auto_all", "copilot")).toBe(true);
    expect(needsTerms("autonomous", "paused")).toBe(true);
    expect(needsTerms("auto_strong", "auto_all")).toBe(false);
    expect(needsTerms("autonomous", "auto_strong")).toBe(true);
    expect(needsTerms("autonomous", "autonomous")).toBe(false);
    expect(needsTerms("auto_all", "autonomous")).toBe(false);
    expect(needsTerms("copilot", "auto_all")).toBe(false);
    expect(needsTerms(null, "copilot")).toBe(false);
  });

  it("words the terms dialog for a mode and for Confirm again", () => {
    expect(termsTitle(false)).toBe("Turn on automatic submission?");
    expect(termsTitle(true)).toBe("Confirm automatic submission again");
    expect([termsButton(false), termsButton(true)]).toEqual(["Continue", "Confirm"]);
    expect(termsMode("auto_all")).toBe("Auto (everything): Submits every match without asking.");
    expect(termsMode("constructor")).toBeNull();
    expect(termsMode(null)).toBeNull();
  });
});

describe("the worker and the consent", () => {
  it("says the worker's state in words, and a status that could not be read is no worker", () => {
    expect(workerState(null)).toBe("disabled");
    expect(workerState(automationStatus({ worker_enabled: false }))).toBe("disabled");
    expect(workerState(automationStatus())).toBe("online");
    expect(workerText("online")).toBe("Worker online");
    expect(workerText("disabled")).toBe("Automatic submission not available");
    expect(lastSeen(automationStatus())).toBeNull();
    expect(lastSeen(automationStatus({ worker_online: false }))).toMatch(/^Last seen .*2026/);
  });

  it("reads a consent it does not know as expired, and dates it", () => {
    const expiring = automationStatus({ consent_state: "expiring", consent_expires_at: "2026-12-26T12:00:00Z" });
    expect(consentText(consentOf(expiring))).toBe("Consent expiring soon");
    expect(consentDate(expiring)).toMatch(/^Expires .*2026/);
    const odd = { consent_state: "lapsed", consent_expires_at: "2026-12-01T12:00:00Z" } as never;
    expect(consentOf(odd)).toBe("expired");
    expect(consentDate(odd)).toMatch(/^Expired .*2026/);
    expect(consentDate(automationStatus())).toBeNull();
  });

  it("counts a portal's consent as expiring in its last five days", () => {
    const at = (days: number) => new Date(NOW + days * 86_400_000).toISOString();
    expect(portalConsentState(at(10), NOW)).toBe("ok");
    expect(portalConsentState(at(4), NOW)).toBe("expiring");
    expect(portalConsentState(at(-1), NOW)).toBe("expired");
    expect(portalConsentState(null, NOW)).toBe("expired");
    expect(portalConsentState("not a date", NOW)).toBe("expired");
  });
});

describe("a pause", () => {
  it("says why in words, never the code", () => {
    expect(pausedText("2026-12-20T12:00:00Z", "auto_anomaly")).toMatch(
      /^Paused since .+: several automatic submissions in a row went wrong\.$/,
    );
    expect(pausedText("2026-12-20T12:00:00Z", null)).toMatch(/: you paused Hunter\.$/);
    expect(pausedText("2026-12-20T12:00:00Z", "brand_new")).toMatch(/: Brand new\.$/);
  });

  it("offers Resume unless the account's lifecycle set it, and reads the profile without a status", () => {
    const at = "2026-12-20T12:00:00Z";
    expect(pauseOf(automationStatus({ paused_at: at, paused_reason: "user" }), profile())).toMatchObject({
      canResume: true,
    });
    const inactive = pauseOf(automationStatus({ paused_at: at, paused_reason: "account_inactive" }), profile());
    expect(inactive).toMatchObject({ canResume: false });
    expect(inactive?.text).toMatch(/lost its staff role/);
    expect(pauseOf(null, profile({ paused_at: at, paused_reason: "user" }))?.text).toMatch(/you paused Hunter/);
    // The status is the newer word: a pause it no longer has is over.
    expect(pauseOf(automationStatus(), profile({ paused_at: at }))).toBeNull();
  });
});

describe("the automation section", () => {
  it('offers "Pause everything" outside Copilot and while not paused, with no step-up', () => {
    expect(automationParts(automationStatus(), profile()).canPause).toBe(false);
    expect(automationParts(automationStatus(), profile({ apply_mode: "review_each" })).canPause).toBe(true);
    const paused = automationStatus({ paused_at: "2026-12-20T12:00:00Z", paused_reason: "user" });
    expect(automationParts(paused, profile({ apply_mode: "review_each" })).canPause).toBe(false);
    expect(DONE.pause).toBe("Hunter is paused. Nothing is submitted until you resume.");
  });

  it("shows the consent and Confirm again in an automatic mode with the worker on", () => {
    const auto = profile({ apply_mode: "auto_all", auto_mode_confirmed_at: "2026-12-01T12:00:00Z" });
    expect(automationParts(automationStatus(), auto)).toMatchObject({
      showsConsent: true,
      canConfirmAgain: true,
      notice: null,
    });
    // Back in Copilot, a consent once given still shows; Confirm again does not.
    expect(
      automationParts(automationStatus(), profile({ auto_mode_confirmed_at: "2026-12-01T12:00:00Z" })),
    ).toMatchObject({ showsConsent: true, canConfirmAgain: false });
    expect(automationParts(null, auto)).toMatchObject({
      showsConsent: false,
      canConfirmAgain: false,
      notice: "This server does not submit applications automatically yet. Hunter prepares them and you submit.",
    });
  });

  it("counts the warm-up, one and many", () => {
    expect(automationParts(automationStatus({ warmup_remaining: 1 }), profile()).warmup).toBe(
      "Warm-up: the next 1 automatic submission waits for your approval.",
    );
    expect(automationParts(automationStatus({ warmup_remaining: 3 }), profile()).warmup).toBe(
      "Warm-up: the next 3 automatic submissions wait for your approval.",
    );
    expect(automationParts(automationStatus(), profile()).warmup).toBeNull();
    expect(automationParts(null, profile({ warmup_remaining: 3 })).warmup).toBeNull();
  });
});

describe("what Autonomous mode still leaves for you", () => {
  const at = (days: number) => new Date(NOW + days * 86_400_000).toISOString();
  const match = (patch = {}) => ({
    items: [],
    known_boards: [],
    search_api: null,
    employer_match: { enabled: true, matched_7d: 4, pending: 2, late: 1, unmatched: 3, ...patch },
  });

  it("lists the employer match's counts and each portal without Autonomous accounts", () => {
    const status = automationStatus({
      portal_vendors: [
        portalVendor(),
        portalVendor({ vendor: "icims", label: "iCIMS", autonomous_enabled: true, autonomous_expires_at: at(-2) }),
        portalVendor({
          vendor: "taleo",
          label: "Oracle Taleo",
          autonomous_enabled: true,
          autonomous_expires_at: at(10),
        }),
        portalVendor({ vendor: "oracle", label: "Oracle Recruiting Cloud", enabled: false, available: false }),
        portalVendor({ vendor: "mygreenhouse", label: "MyGreenhouse", applies: false, autonomous_consent_text: "" }),
      ],
    });
    expect(waitingList(status, match(), NOW)).toEqual([
      "3 LinkedIn/Indeed jobs Hunter could not find on an employer site.",
      "1 found on the employer site but already tailored for LinkedIn.",
      "4 matched this week.",
      "Workday: Autonomous accounts are off, so its jobs wait for your approval.",
      "iCIMS: your consent to Autonomous accounts has lapsed. Confirm it again in Vault.",
    ]);
  });

  it("drops the counts that are nought, and is empty when nothing waits or nothing could be read", () => {
    expect(waitingList(automationStatus(), match({ matched_7d: 0, late: 0, unmatched: 1 }), NOW)).toEqual([
      "1 LinkedIn/Indeed job Hunter could not find on an employer site.",
    ]);
    expect(waitingList(automationStatus(), match({ matched_7d: 0, late: 0, unmatched: 0 }), NOW)).toEqual([]);
    expect(waitingList(automationStatus(), match({ enabled: false }), NOW)).toEqual([]);
    expect(waitingList(null, null, NOW)).toEqual([]);
  });
});

describe("the pace preview", () => {
  it("shows the next slot and today's count from the status", () => {
    const lines = pacePreview(automationStatus(), profile());
    expect(lines[0]).toMatch(/^Next submission slot: .*2026.*\.$/);
    expect(lines[1]).toBe("Submitted automatically today: 2 of 5.");
    expect(lines[2]).toBe("This preview uses your saved settings. Save to update it.");
  });

  it("says when no slot is open, and shows nothing without a status", () => {
    expect(pacePreview(automationStatus({ next_slot: null, clicks_today: 5 }), profile())[0]).toBe(
      "No submission slot is open under these settings.",
    );
    expect(pacePreview(null, profile())).toEqual([]);
  });
});
