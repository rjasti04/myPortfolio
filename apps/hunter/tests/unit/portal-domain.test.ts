import { describe, expect, it } from "vitest";
import { MESSAGES } from "@/api/messages";
import {
  accountSwitches,
  autonomousSwitch,
  consentCard,
  consentIds,
  DONE,
  hasAccountSwitches,
  type PortalEntry,
  portalEntries,
  portalRefusal,
  switchBody,
} from "@/domain/portal";
import { NOW, portalAccount, portalStatus, portalVendor } from "../stand-in";

/* Ported from the old page's cases (`frontend/tests/hunter-vault.test.js`, its Workday part, and
   `frontend/tests/hunter-portal.test.js`), as words and choices. */
const days = (n: number) => new Date(NOW + n * 86_400_000).toISOString();
const entry = (vendor: string): PortalEntry => {
  const found = portalEntries(portalStatus()).find((item) => item.vendor === vendor);
  if (!found) throw new Error(vendor);
  return found;
};

describe("one consent card per portal vendor (R41)", () => {
  it("draws one card per vendor, Workday first from its own fields, each with its own text", () => {
    const entries = portalEntries(portalStatus());
    expect(entries.map(({ vendor }) => vendor)).toEqual(["workday", "icims", "mygreenhouse"]);
    expect(entries[0]).toMatchObject({
      label: "Workday",
      consent_text: "Workday terms restrict automated use.\nHunter creates an account in your name.",
      consent_version: "wd-2026-10",
      autonomous_consent_text: "Workday: Hunter creates accounts on its own.",
    });
    const workday = consentCard(portalStatus(), entry("workday"), NOW);
    expect(workday.isExperimental).toBe(false);
    expect(consentIds("workday").card).toBe("hunter-portal-consent");
    const icims = consentCard(portalStatus(), entry("icims"), NOW);
    expect(icims).toMatchObject({
      title: "iCIMS automation",
      isExperimental: true,
      badge: { text: "Off", tone: "muted" },
      asksConsent: true,
      consentAction: "Enable",
      consentActionLabel: "Enable: iCIMS automation",
      canDisable: false,
    });
    expect(icims.experimentalNote).toMatch(/^Experimental: Hunter's iCIMS steps follow its public documentation/);
    expect(consentIds("icims")).toMatchObject({
      card: "hunter-portal-consent-icims",
      ack: "hunter-portal-consent-icims-ack",
      enable: "hunter-portal-enable-icims",
    });
    expect(consentCard(portalStatus(), entry("mygreenhouse"), NOW).purpose).toMatch(
      /only to read your application statuses/,
    );
  });

  it("hides the cards when the operator has not offered automation and the user never opted in", () => {
    const off = portalStatus({ portal_automation_offered: false, portal_automation_enabled: false });
    expect(portalEntries(off)).toEqual([]);
    expect(portalEntries(null)).toEqual([]);
    const optedIn = portalStatus({
      portal_automation_offered: false,
      portal_vendors: [portalVendor({ vendor: "taleo", label: "Oracle Taleo", enabled: true })],
    });
    expect(portalEntries(optedIn).map(({ vendor }) => vendor)).toEqual(["workday", "taleo"]);
  });

  it('offers "Confirm again" once the consent is 5 days or less from lapsing, and Disable while on', () => {
    const near = portalStatus({ portal_consent_expires_at: days(3) });
    const card = consentCard(near, portalEntries(near)[0] as PortalEntry, NOW);
    expect(card).toMatchObject({
      badge: { text: "On", tone: "ok" },
      asksConsent: true,
      consentAction: "Confirm again",
      consentActionLabel: null,
      canDisable: true,
      disableLabel: null,
    });
    expect(card.expiry).toMatch(/^Consent valid until /);
    const far = consentCard(portalStatus(), entry("workday"), NOW);
    expect(far.asksConsent).toBe(false);
    expect(far.canDisable).toBe(true);
  });

  it("says why an enabled vendor is not running: a lapsed consent, or the server's switch", () => {
    const lapsed = portalStatus({ portal_automation_available: false, portal_consent_expires_at: days(-1) });
    const card = consentCard(lapsed, portalEntries(lapsed)[0] as PortalEntry, NOW);
    expect(card.badge).toEqual({ text: "On, but not running", tone: "warn" });
    expect(card.warning).toMatch(/consent has lapsed/);
    expect(card.expiry).toMatch(/^Consent expired /);
    expect(card.asksConsent).toBe(true);

    const serverOff = portalStatus({
      portal_automation_available: false,
      portal_automation_offered: false,
      portal_consent_expires_at: days(-1),
    });
    const blamed = consentCard(serverOff, portalEntries(serverOff)[0] as PortalEntry, NOW);
    expect(blamed.warning).toMatch(/switched off on this server/);
    expect(blamed.warning).not.toMatch(/consent has lapsed/);
    expect(blamed.asksConsent).toBe(false);
    expect(blamed.canDisable).toBe(true);

    const taleo = consentCard(
      portalStatus(),
      portalVendor({ vendor: "taleo", label: "Oracle Taleo", available: false, consent_expires_at: null }),
      NOW,
    );
    expect(taleo.badge.text).toBe("On, but not running");
    expect(taleo.warning).toMatch(/so Hunter does not use Oracle Taleo/);
    expect(taleo.disableLabel).toBe("Disable Oracle Taleo automation");
  });

  it("sends the consent version only to turn a vendor on", () => {
    expect(switchBody("icims", true, "icims-v1")).toEqual({
      vendor: "icims",
      enabled: true,
      consent_version: "icims-v1",
    });
    expect(switchBody("workday", false, "wd-2026-10")).toEqual({ vendor: "workday", enabled: false });
  });

  it("words a refusal for the vendor it is about", () => {
    for (const code of [
      "portal_automation_off",
      "portal_automation_disabled",
      "portal_consent_required",
      "unknown_vendor",
      "step_up_required",
    ]) {
      expect(MESSAGES[code], code).toBeTruthy();
    }
    expect(portalRefusal("portal_automation_disabled", "x", "iCIMS")).toBe(
      "iCIMS automation is switched off on this server.",
    );
    expect(portalRefusal("portal_consent_required", "x", "iCIMS")).toBe(
      "Read and accept the iCIMS terms below before turning this on.",
    );
    const workday = MESSAGES.portal_consent_required as string;
    expect(portalRefusal("portal_consent_required", workday, "Workday")).toBe(workday);
    expect(DONE.confirmed("Workday")).toBe("Workday consent confirmed for another 30 days.");
  });
});

describe("Autonomous accounts (R41)", () => {
  it("sits under each applying vendor with its own text, and not under MyGreenhouse", () => {
    const workday = autonomousSwitch(entry("workday"), NOW);
    expect(workday).toMatchObject({
      id: "hunter-portal-autonomous",
      label: "Let Autonomous mode create employer accounts",
      text: "Workday: Hunter creates accounts on its own.",
      isOn: false,
      isDisabled: false,
      hint: "Off: Autonomous mode leaves these applications for you to approve.",
    });
    expect(autonomousSwitch(entry("icims"), NOW)?.id).toBe("hunter-portal-autonomous-icims");
    expect(autonomousSwitch(entry("mygreenhouse"), NOW)).toBeNull();
  });

  it('shows an opt-in as on with its expiry, and a lapsed one as off with "Consent expired"', () => {
    const on = autonomousSwitch(portalVendor({ autonomous_enabled: true, autonomous_expires_at: days(25) }), NOW);
    expect(on?.isOn).toBe(true);
    expect(on?.hint).toMatch(/^Consent valid until .+\.$/);
    const lapsed = autonomousSwitch(portalVendor({ autonomous_enabled: true, autonomous_expires_at: days(-1) }), NOW);
    expect(lapsed?.isOn).toBe(false);
    expect(lapsed?.hint).toMatch(/^Consent expired /);
    const reworded = autonomousSwitch(portalVendor({ autonomous_enabled: true, autonomous_expires_at: null }), NOW);
    expect(reworded?.hint).toBe("Its wording changed: turn it on again to accept it.");
  });

  it("is disabled while the vendor's own automation is off, unless it is on", () => {
    const off = autonomousSwitch(
      portalVendor({ label: "iCIMS", vendor: "icims", enabled: false, available: false }),
      NOW,
    );
    expect(off).toMatchObject({ isDisabled: true, hint: "Turn on iCIMS automation above first." });
    const stillOn = autonomousSwitch(
      portalVendor({ enabled: false, available: false, autonomous_enabled: true, autonomous_expires_at: days(5) }),
      NOW,
    );
    expect(stillOn?.isDisabled).toBe(false);
    expect(DONE.autonomous("iCIMS", true)).toBe("Autonomous mode may now create iCIMS accounts for 30 days.");
  });
});

describe("a Workday account's switches", () => {
  it("offers them only on Workday accounts", () => {
    expect(hasAccountSwitches(portalAccount())).toBe(true);
    expect(hasAccountSwitches(portalAccount({ vendor: "greenhouse" }))).toBe(false);
  });

  it("shows the last and next check, and the next only while the checks are on", () => {
    const [bot, checks] = accountSwitches(portalAccount());
    expect(bot).toMatchObject({ name: "bot_access", label: "Let Hunter sign in", isOn: false });
    expect(bot.hint).toMatch(/stops at any code or CAPTCHA/);
    expect(checks).toMatchObject({ name: "status_checks", label: "Check application status daily", isOn: true });
    expect(checks.hint).toMatch(/^Last checked .+, next check .+\.$/);
    const [, off] = accountSwitches(portalAccount({ status_checks_enabled: false, last_status_check_at: null }));
    expect(off.hint).toBe("Not checked yet.");
    expect(DONE.botAccess(true)).toBe("Hunter may sign in to this account.");
    expect(DONE.statusChecks(false)).toBe("Daily status checks are off.");
  });
});
