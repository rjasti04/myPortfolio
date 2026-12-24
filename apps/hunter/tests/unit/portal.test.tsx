import { within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MESSAGES } from "@/api/messages";
import type { AutomationStatus, PortalVendorStatus } from "@/api/types";
import { NOT_CHANGED } from "@/domain/stepup";
import { ACCOUNTS, automationStatus, portalAccount, portalAccounts, portalStatus, portalVendor } from "../stand-in";
import { heading, open, screen, status, waitFor } from "./page";

/* R41: Vault's portal pieces, ported from `frontend/js/hunter/hunter-portal.js`,
   `frontend/tests/hunter-portal.test.js` and the Workday cases of `hunter-vault.test.js`: one
   consent card per vendor, the Autonomous account switch, and a Workday account's two switches. */

const LIST = "GET /hunter/vault/accounts";
const STATUS = "GET /hunter/automation/status";
const STEP_UP = "POST /hunter/step-up";
const SWITCH = "PUT /hunter/portal-automation";
const AUTONOMOUS = "PUT /hunter/portal-automation/autonomous";
const GRANT = { step_up_expires_at: "2026-12-23T09:05:00Z", max_age_seconds: 300 };
const ASKS = status(403, "step_up_required");
const ACME = portalAccount();
const BOT = `POST /hunter/vault/accounts/${ACME.id}/bot-access`;
const CHECKS = `PATCH /hunter/vault/accounts/${ACME.id}/status-checks`;

const days = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();

/** Each answer in turn, the last one for good. */
const inTurn = (...answers: unknown[]) => {
  let at = 0;
  return () => answers[Math.min(at++, answers.length - 1)];
};

/** Workday off and offered, as the old page's tests' status had it, with no other vendor. */
const workdayOff = (patch: Partial<AutomationStatus> = {}) =>
  automationStatus({
    portal_automation_offered: true,
    portal_consent_text: "Workday terms restrict automated use.\nHunter creates an account in your name.",
    portal_consent_version: "wd-2026-10",
    ...patch,
  });

/** The status with one vendor's entry changed. */
const withVendor = (vendor: string, patch: Partial<PortalVendorStatus>, base = portalStatus()) => ({
  ...base,
  portal_vendors: base.portal_vendors?.map((entry) => (entry.vendor === vendor ? { ...entry, ...patch } : entry)),
});

async function openVault(answers: Parameters<typeof open>[1] = {}) {
  const page = await open("/vault", { [LIST]: portalAccounts(), [STATUS]: portalStatus(), ...answers });
  await heading("Vault");
  await screen.findByRole("note");
  return page;
}

const card = (name: string) => within(screen.getByRole("region", { name: `${name} automation` }));
const stepUp = () => within(screen.getByRole("dialog", { name: "Confirm it is you" }));
const latest = () => screen.getByRole("status", { name: "Latest change" });
const rowOf = (id: string) => document.querySelector<HTMLElement>(`li[data-id="${id}"]`) as HTMLElement;
const follows = (a: Node, b: Node) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
const passStepUp = async (user: Awaited<ReturnType<typeof openVault>>["user"]) => {
  await user.type(stepUp().getByLabelText("Password"), "pw");
  await user.click(stepUp().getByRole("button", { name: "Confirm" }));
};

describe("the consent cards", () => {
  it("are one per vendor the status offers, Workday first, above the accounts", async () => {
    await openVault();
    const cards = screen.getAllByRole("region", { name: / automation$/ });
    expect(cards.map((node) => node.querySelector("h2")?.textContent)).toEqual([
      "Workday automation",
      "iCIMS automation",
      "MyGreenhouse automation",
    ]);
    expect(cards[0]).toHaveAttribute("id", "hunter-portal-consent");
    expect(follows(cards[2]!, screen.getByRole("region", { name: /^Portal accounts/ }))).toBe(true);
    expect(card("Workday").queryByText("Experimental")).toBeNull();
    expect(card("Workday").getByText("On")).toBeVisible();
    expect(card("iCIMS").getByText("Experimental")).toBeVisible();
    expect(card("iCIMS").getByText("Off")).toBeVisible();
    expect(card("iCIMS").getByRole("region", { name: "iCIMS automation terms" })).toHaveTextContent("iCIMS terms.");
    expect(card("MyGreenhouse").getByText(/only to read your application statuses/)).toBeVisible();
  });

  it("show the consent as plain text, never markup", async () => {
    await openVault({ [STATUS]: workdayOff({ portal_consent_text: "<b>Terms</b>\nline two" }) });
    const text = card("Workday").getByRole("region", { name: "Workday automation terms" });
    expect(text.textContent).toBe("<b>Terms</b>\nline two");
    expect(text.querySelector("b")).toBeNull();
  });

  it("are not drawn when the operator has not offered Workday and the user never opted in, or the status failed", async () => {
    await openVault({ [STATUS]: automationStatus() });
    expect(screen.queryByRole("region", { name: "Workday automation" })).toBeNull();
    expect(rowOf(ACME.id)).not.toBeNull();
  });

  it("drop alone when the status cannot be read", async () => {
    await openVault({ [STATUS]: status(500) });
    expect(screen.queryByRole("region", { name: / automation$/ })).toBeNull();
    expect(rowOf(ACME.id)).not.toBeNull();
  });

  it("turn on only with the box ticked, through the step-up, with the version served", async () => {
    const { user, to } = await openVault({
      [STATUS]: workdayOff(),
      [SWITCH]: inTurn(
        ASKS,
        workdayOff({
          portal_automation_enabled: true,
          portal_automation_available: true,
          portal_consent_expires_at: days(30),
        }),
      ),
      [STEP_UP]: GRANT,
    });
    const box = card("Workday").getByRole("checkbox", { name: "I have read this and accept it" });
    expect(box).not.toBeChecked();
    expect(box).toHaveAccessibleDescription(/Workday terms restrict automated use/);
    await user.click(card("Workday").getByRole("button", { name: "Enable" }));
    expect(card("Workday").getByRole("alert")).toHaveTextContent("Tick the box to accept the Workday terms first.");
    expect(box).toHaveAttribute("aria-invalid", "true");
    expect(box).toHaveFocus();
    expect(to(SWITCH)).toHaveLength(0);

    await user.click(box);
    expect(card("Workday").queryByRole("alert")).toBeNull();
    await user.click(card("Workday").getByRole("button", { name: "Enable" }));
    await passStepUp(user);
    await waitFor(() => expect(to(SWITCH)).toHaveLength(2));
    expect(to(SWITCH)[1]?.json).toEqual({ vendor: "workday", enabled: true, consent_version: "wd-2026-10" });
    await waitFor(() => expect(card("Workday").getByText("On")).toBeVisible());
    expect(card("Workday").getByText(/^Consent valid until/)).toBeVisible();
    expect(card("Workday").queryByRole("button", { name: "Confirm again" })).toBeNull();
    expect(latest()).toHaveTextContent("Workday automation is on.");
    await waitFor(() => expect(card("Workday").getByRole("button", { name: "Disable" })).toHaveFocus());
  });

  it("turn off with no step-up, and give the focus to Enable", async () => {
    const { user, to } = await openVault({
      [STATUS]: workdayOff({
        portal_automation_enabled: true,
        portal_automation_available: true,
        portal_consent_expires_at: days(3),
      }),
      [SWITCH]: workdayOff(),
    });
    expect(card("Workday").getByRole("button", { name: "Confirm again" })).toBeVisible();
    await user.click(card("Workday").getByRole("button", { name: "Disable" }));
    await waitFor(() => expect(card("Workday").getByRole("button", { name: "Enable" })).toHaveFocus());
    expect(to(SWITCH)[0]?.json).toEqual({ vendor: "workday", enabled: false });
    expect(to(STEP_UP)).toHaveLength(0);
    expect(latest()).toHaveTextContent("Workday automation is off.");
  });

  it('offer "Confirm again" only from 5 days before the consent lapses', async () => {
    await openVault({
      [STATUS]: workdayOff({
        portal_automation_enabled: true,
        portal_automation_available: true,
        portal_consent_expires_at: days(6),
      }),
    });
    expect(card("Workday").queryByRole("button", { name: "Confirm again" })).toBeNull();
    expect(card("Workday").queryByRole("checkbox")).toBeNull();
  });

  it("say why an enabled vendor does not run: the server's switch, or a lapsed consent to confirm again", async () => {
    await openVault({
      [STATUS]: workdayOff({
        portal_automation_enabled: true,
        portal_automation_offered: false,
        portal_consent_expires_at: days(10),
      }),
    });
    expect(card("Workday").getByText(/switched off on this server/)).toBeVisible();
    expect(card("Workday").getByText("On, but not running")).toBeVisible();
  });

  it("with a lapsed consent, ask for it again", async () => {
    await openVault({
      [STATUS]: workdayOff({ portal_automation_enabled: true, portal_consent_expires_at: days(-1) }),
    });
    expect(card("Workday").getByText(/consent has lapsed/)).toBeVisible();
    expect(card("Workday").getByText(/^Consent expired/)).toBeVisible();
    expect(card("Workday").getByRole("button", { name: "Confirm again" })).toBeVisible();
  });

  it("with the operator's switch off and a lapsed consent, blame the server and offer only Disable", async () => {
    await openVault({
      [STATUS]: workdayOff({
        portal_automation_enabled: true,
        portal_automation_offered: false,
        portal_consent_expires_at: days(-1),
      }),
    });
    expect(card("Workday").getByText(/switched off on this server/)).toBeVisible();
    expect(card("Workday").queryByText(/consent has lapsed/)).toBeNull();
    expect(card("Workday").queryByRole("button", { name: "Confirm again" })).toBeNull();
    expect(card("Workday").queryByRole("checkbox", { name: "I have read this and accept it" })).toBeNull();
    expect(card("Workday").getByRole("button", { name: "Disable" })).toBeVisible();
  });

  it("enable another vendor with its own consent version, named for it", async () => {
    const { user, to } = await openVault({ [SWITCH]: inTurn(ASKS, portalStatus()), [STEP_UP]: GRANT });
    const enable = card("iCIMS").getByRole("button", { name: "Enable: iCIMS automation" });
    await user.click(enable);
    expect(card("iCIMS").getByRole("alert")).toHaveTextContent("Tick the box to accept the iCIMS terms first.");
    expect(to(SWITCH)).toHaveLength(0);
    await user.click(card("iCIMS").getByRole("checkbox", { name: "I have read this and accept it" }));
    await user.click(enable);
    await passStepUp(user);
    await waitFor(() => expect(to(SWITCH)).toHaveLength(2));
    expect(to(SWITCH)[1]?.json).toEqual({ vendor: "icims", enabled: true, consent_version: "icims-v1" });
  });

  it("take a tick for the wording it was given: new terms in the status untick it, and Enable sends nothing", async () => {
    const revised = withVendor(
      "icims",
      { consent_text: "iCIMS terms, revised.", consent_version: "icims-v2" },
      {
        ...portalStatus(),
        portal_automation_enabled: false,
      },
    );
    const { user, to } = await openVault({ [SWITCH]: revised });
    const box = card("iCIMS").getByRole("checkbox", { name: "I have read this and accept it" });
    await user.click(box);
    expect(box).toBeChecked();
    // Another change answers with the status as it is now, and the cache takes it.
    await user.click(card("Workday").getByRole("button", { name: "Disable" }));
    await waitFor(() =>
      expect(card("iCIMS").getByRole("region", { name: "iCIMS automation terms" })).toHaveTextContent(
        "iCIMS terms, revised.",
      ),
    );
    expect(card("iCIMS").getByRole("checkbox", { name: "I have read this and accept it" })).not.toBeChecked();
    await user.click(card("iCIMS").getByRole("button", { name: "Enable: iCIMS automation" }));
    expect(card("iCIMS").getByRole("alert")).toHaveTextContent("Tick the box to accept the iCIMS terms first.");
    expect(to(SWITCH).filter(({ json }) => (json as { vendor: string }).vendor === "icims")).toHaveLength(0);
  });

  it("word a refusal for the vendor it is about", async () => {
    const { user } = await openVault({ [SWITCH]: status(409, "portal_automation_disabled") });
    await user.click(card("iCIMS").getByRole("checkbox", { name: "I have read this and accept it" }));
    await user.click(card("iCIMS").getByRole("button", { name: "Enable: iCIMS automation" }));
    expect(await card("iCIMS").findByRole("alert")).toHaveTextContent(
      "iCIMS automation is switched off on this server.",
    );
  });

  it("say nothing changed when the step-up is cancelled", async () => {
    const { user } = await openVault({ [SWITCH]: ASKS });
    await user.click(card("iCIMS").getByRole("checkbox", { name: "I have read this and accept it" }));
    await user.click(card("iCIMS").getByRole("button", { name: "Enable: iCIMS automation" }));
    await user.click(stepUp().getByRole("button", { name: "Cancel" }));
    expect(await card("iCIMS").findByText(NOT_CHANGED)).toBeVisible();
  });

  it("say why another enabled vendor is not running, and disable it with no step-up", async () => {
    const taleo = portalVendor({
      vendor: "taleo",
      label: "Oracle Taleo",
      experimental: true,
      enabled: true,
      available: false,
      consent_version: "taleo-v1",
      consent_expires_at: null,
      autonomous_consent_text: "",
    });
    const base = portalStatus();
    const { user, to } = await openVault({
      [STATUS]: { ...base, portal_vendors: [...(base.portal_vendors ?? []), taleo] },
      [SWITCH]: base,
    });
    expect(card("Oracle Taleo").getByText("On, but not running")).toBeVisible();
    expect(card("Oracle Taleo").getByText(/so Hunter does not use Oracle Taleo/)).toBeVisible();
    await user.click(card("Oracle Taleo").getByRole("button", { name: "Disable Oracle Taleo automation" }));
    await waitFor(() => expect(to(SWITCH)).toHaveLength(1));
    expect(to(SWITCH)[0]?.json).toEqual({ vendor: "taleo", enabled: false });
    expect(to(STEP_UP)).toHaveLength(0);
  });
});

describe("Autonomous accounts", () => {
  const NAME = "Let Autonomous mode create employer accounts";

  it("sit under each applying vendor's card with their own text, and not under MyGreenhouse", async () => {
    await openVault();
    const box = card("Workday").getByRole("checkbox", { name: NAME });
    expect(box).not.toBeChecked();
    expect(box).toBeEnabled();
    const text = card("Workday").getByRole("region", { name: "Workday Autonomous account terms" });
    expect(text).toHaveTextContent("Workday: Hunter creates accounts on its own.");
    expect(box.getAttribute("aria-describedby")?.split(" ")).toContain(text.id);
    expect(box).toHaveAttribute("id", "hunter-portal-autonomous");
    expect(card("iCIMS").getByRole("checkbox", { name: NAME })).toHaveAttribute("id", "hunter-portal-autonomous-icims");
    expect(card("MyGreenhouse").queryByRole("checkbox", { name: NAME })).toBeNull();
  });

  it('show an opt-in as on with its expiry, and a lapsed one as off with "Consent expired"', async () => {
    const lapsed = withVendor(
      "icims",
      { enabled: true, available: true, autonomous_enabled: true, autonomous_expires_at: days(-1) },
      withVendor("workday", { autonomous_enabled: true, autonomous_expires_at: days(25) }),
    );
    await openVault({ [STATUS]: lapsed });
    const on = card("Workday").getByRole("checkbox", { name: NAME });
    expect(on).toBeChecked();
    expect(on).toHaveAccessibleDescription(/Consent valid until/);
    const off = card("iCIMS").getByRole("checkbox", { name: NAME });
    expect(off).not.toBeChecked();
    expect(off).toHaveAccessibleDescription(/Consent expired/);
  });

  it("turn on through the step-up with their own consent version, and keep the focus", async () => {
    const running = withVendor("icims", { enabled: true, available: true });
    const { user, to } = await openVault({
      [STATUS]: running,
      [AUTONOMOUS]: inTurn(
        ASKS,
        withVendor("icims", { autonomous_enabled: true, autonomous_expires_at: days(30) }, running),
      ),
      [STEP_UP]: GRANT,
    });
    const box = card("iCIMS").getByRole("checkbox", { name: NAME });
    await user.click(box);
    await passStepUp(user);
    await waitFor(() => expect(to(AUTONOMOUS)).toHaveLength(2));
    expect(to(AUTONOMOUS)[1]?.json).toEqual({ vendor: "icims", enabled: true, consent_version: "icims-auto-v1" });
    expect(to(SWITCH)).toHaveLength(0);
    await waitFor(() => expect(card("iCIMS").getByRole("checkbox", { name: NAME })).toBeChecked());
    expect(card("iCIMS").getByRole("checkbox", { name: NAME })).toHaveFocus();
    expect(latest()).toHaveTextContent("Autonomous mode may now create iCIMS accounts for 30 days.");
  });

  it("turn off with no step-up", async () => {
    const on = withVendor("workday", { autonomous_enabled: true, autonomous_expires_at: days(10) });
    const { user, to } = await openVault({ [STATUS]: on, [AUTONOMOUS]: portalStatus() });
    await user.click(card("Workday").getByRole("checkbox", { name: NAME }));
    await waitFor(() => expect(to(AUTONOMOUS)).toHaveLength(1));
    expect(to(AUTONOMOUS)[0]?.json).toEqual({ vendor: "workday", enabled: false });
    expect(to(STEP_UP)).toHaveLength(0);
    await waitFor(() => expect(card("Workday").getByRole("checkbox", { name: NAME })).not.toBeChecked());
  });

  it("cannot be turned on while the vendor's own automation is off", async () => {
    await openVault();
    const box = card("iCIMS").getByRole("checkbox", { name: NAME });
    expect(box).toBeDisabled();
    expect(box).toHaveAccessibleDescription(/Turn on iCIMS automation above first/);
  });

  it("go back and say why when the server refuses", async () => {
    const { user } = await openVault({ [AUTONOMOUS]: status(409, "portal_automation_off") });
    const box = card("Workday").getByRole("checkbox", { name: NAME });
    await user.click(box);
    expect(await card("Workday").findByRole("alert")).toHaveTextContent(MESSAGES.portal_automation_off!);
    expect(box).not.toBeChecked();
  });

  it("have a message for every code the route can refuse with", () => {
    for (const code of [
      "portal_automation_off",
      "portal_automation_disabled",
      "portal_consent_required",
      "unknown_vendor",
      "step_up_required",
    ]) {
      expect(MESSAGES[code as keyof typeof MESSAGES], code).toBeTruthy();
    }
  });
});

describe("a Workday account's switches", () => {
  it('turn "Let Hunter sign in" on through the step-up, and keep the focus on it', async () => {
    const { user, to } = await openVault({
      [BOT]: inTurn(ASKS, portalAccount({ bot_access_enabled: true })),
      [STEP_UP]: GRANT,
    });
    const box = within(rowOf(ACME.id)).getByRole("checkbox", { name: "Let Hunter sign in" });
    expect(box).toHaveAccessibleDescription(/once per attempt, never retries/);
    await user.click(box);
    await passStepUp(user);
    await waitFor(() => expect(to(BOT)).toHaveLength(2));
    expect(to(BOT)[1]?.json).toEqual({ enabled: true });
    await waitFor(() => expect(box).toBeChecked());
    expect(box).toHaveFocus();
    expect(latest()).toHaveTextContent("Hunter may sign in to this account.");
  });

  it("go back when the step-up is cancelled, and say so on the row", async () => {
    const { user } = await openVault({ [BOT]: ASKS });
    const box = within(rowOf(ACME.id)).getByRole("checkbox", { name: "Let Hunter sign in" });
    await user.click(box);
    await user.click(stepUp().getByRole("button", { name: "Cancel" }));
    expect(await within(rowOf(ACME.id)).findByText(/cancelled/)).toBeVisible();
    expect(box).not.toBeChecked();
  });

  it("turn daily status checks off with no step-up, after the last and next check", async () => {
    const { user, to } = await openVault({ [CHECKS]: portalAccount({ status_checks_enabled: false }) });
    const box = within(rowOf(ACME.id)).getByRole("checkbox", { name: "Check application status daily" });
    expect(box).toHaveAccessibleDescription(/^Last checked .+, next check .+\.$/);
    await user.click(box);
    await waitFor(() => expect(to(CHECKS)).toHaveLength(1));
    expect(to(CHECKS)[0]?.json).toEqual({ enabled: false });
    expect(to(STEP_UP)).toHaveLength(0);
    await waitFor(() => expect(box).not.toBeChecked());
    expect(latest()).toHaveTextContent("Daily status checks are off.");
  });

  it("are on Workday accounts alone", async () => {
    await openVault();
    for (const account of ACCOUNTS.slice(1, 3)) {
      expect(within(rowOf(account.id)).queryByRole("checkbox")).toBeNull();
    }
  });
});
