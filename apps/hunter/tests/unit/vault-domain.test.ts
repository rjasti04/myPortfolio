import { describe, expect, it } from "vitest";
import { PORTAL_STATES } from "@/domain/labels";
import {
  accountBadges,
  accountDraft,
  accountMeta,
  accountName,
  accountTitle,
  codeNote,
  countdownAt,
  EXPORT_FILE,
  EXPORT_QUESTION,
  EXPORTED,
  liveAccounts,
  passwordLabel,
  PORTAL_VENDORS,
  readAccount,
  REMASK_MS,
  sendsPassword,
} from "@/domain/vault";
import { ACCOUNTS, portalAccount } from "../stand-in";

/* Ported from the old page's cases (`frontend/tests/hunter-vault.test.js`), as words and choices. */

describe("a revealed password (R40)", () => {
  it("counts down from 30 s, stepped by the second, and is gone at exactly 30 s", () => {
    expect(REMASK_MS).toBe(30_000);
    expect(countdownAt(0)).toBe("Hides in 30 s");
    expect(countdownAt(999)).toBe("Hides in 30 s");
    expect(countdownAt(1_000)).toBe("Hides in 29 s");
    expect(countdownAt(29_000)).toBe("Hides in 1 s");
    expect(countdownAt(29_999)).toBe("Hides in 1 s");
    expect(countdownAt(30_000)).toBeNull();
  });
});

describe("the accounts", () => {
  it("words every portal state", () => {
    const expected = {
      pending_creation: /creating this account/,
      awaiting_verification: /verification email/,
      active: /Active/,
      needs_attention: /needs you to check/,
      locked_out: /Locked out/,
      user_managed: /You manage this account/,
      deletion_requested: /Deletion requested/,
      purged: /Removed/,
    };
    for (const [state, text] of Object.entries(expected)) expect(PORTAL_STATES[state]?.label, state).toMatch(text);
    const badges = accountBadges(portalAccount({ state: "needs_attention" })).map(({ text }) => text);
    expect(badges).toEqual(["Workday", "Hunter needs you to check this account"]);
  });

  it('labels the vendor "Workday", never the raw "workday", in the list and in the add form', () => {
    expect(accountBadges(portalAccount())[0]).toEqual({ text: "Workday", tone: "info" });
    expect(PORTAL_VENDORS.find(([vendor]) => vendor === "workday")?.[1]).toBe("Workday");
    expect(PORTAL_VENDORS.map(([vendor]) => vendor)).toEqual([
      "workday",
      "greenhouse",
      "lever",
      "ashby",
      "icims",
      "taleo",
      "smartrecruiters",
      "successfactors",
      "oracle",
      "mygreenhouse",
      "other",
    ]);
  });

  it("titles and describes each account as the old row did", () => {
    const [workday, greenhouse, oracle] = ACCOUNTS as [
      (typeof ACCOUNTS)[0],
      (typeof ACCOUNTS)[0],
      (typeof ACCOUNTS)[0],
    ];
    expect(accountTitle(workday)).toBe("Acme Analytics");
    expect(accountTitle(oracle)).toBe("initech.fa.oraclecloud.com");
    expect(accountTitle({ company_name: null, tenant_host: null, vendor: "taleo" })).toBe("Oracle Taleo");
    expect(accountName(oracle)).toBe("sam@example.com");
    expect(accountMeta(workday)).toEqual(["acme.wd5.myworkdayjobs.com", "sam@example.com", "No login recorded"]);
    expect(accountMeta(greenhouse)[0]).toBe("sam@example.com · sam-g");
    expect(accountMeta(greenhouse)[1]).toMatch(/^Last login .*2026/);
    expect(accountBadges(greenhouse).map(({ text }) => text)).toEqual(["Greenhouse", "Active", "Rotate recommended"]);
    expect(accountBadges({ vendor: "lever", state: "brand_new", rotation_recommended: false })[1]).toEqual({
      text: "Brand new",
      tone: "muted",
    });
  });

  it("lists only accounts that are still there", () => {
    expect(liveAccounts(ACCOUNTS).map(({ vendor }) => vendor)).toEqual(["workday", "greenhouse", "oracle"]);
  });
});

describe("adding an account", () => {
  const filled = (patch = {}) => ({
    ...accountDraft(),
    login_url: " https://acme.wd5.myworkdayjobs.com/login ",
    login_email: " sam@example.com ",
    ...patch,
  });

  it("needs a full https sign-in address and an email", () => {
    expect(readAccount(filled({ login_url: "http://acme.example/login" }), true).problem).toEqual({
      field: "login_url",
      text: "The sign-in address must be a full https link.",
    });
    expect(readAccount(filled({ login_url: "acme.example" }), true).problem?.field).toBe("login_url");
    expect(readAccount(filled({ login_email: "  " }), true).problem).toEqual({
      field: "login_email",
      text: "Enter the sign-in email.",
    });
  });

  it("needs a password for an import, unless the portal signs in with an emailed code", () => {
    expect(readAccount(filled(), false).problem).toEqual({
      field: "password",
      text: "Enter the portal password, or choose to generate one.",
    });
    for (const vendor of ["oracle", "mygreenhouse"]) {
      expect(readAccount(filled({ vendor }), false).problem, vendor).toBeNull();
      expect(passwordLabel(vendor)).toBe("Password (optional)");
    }
    expect(codeNote("oracle")).toBe(
      "Oracle Recruiting Cloud signs you in with a code sent to your email, so you can leave the password empty.",
    );
    expect(passwordLabel("workday")).toBe("Password");
    expect(codeNote("workday")).toBeNull();
    expect(readAccount(filled({ mode: "generate" }), false).problem).toBeNull();
  });

  it("sends the fields trimmed, the optional ones only when given, and never a password", () => {
    const read = readAccount(filled({ username: "  ", company_name: " Acme " }), true);
    expect(read).toEqual({
      problem: null,
      account: {
        mode: "import",
        vendor: "workday",
        login_url: "https://acme.wd5.myworkdayjobs.com/login",
        login_email: "sam@example.com",
        company_name: "Acme",
      },
    });
    expect(sendsPassword("import", "typed")).toBe(true);
    expect(sendsPassword("import", "")).toBe(false);
    expect(sendsPassword("generate", "typed")).toBe(false);
  });
});

describe("the export", () => {
  it("asks first, warns that the file holds passwords in plain text, and names the file", () => {
    expect(EXPORT_QUESTION.title).toBe("Export your portal passwords?");
    expect(EXPORT_QUESTION.body).toMatch(/every saved portal password in plain text/);
    expect(EXPORT_QUESTION.confirm).toBe("Export passwords");
    expect(EXPORT_QUESTION.isDestructive).toBe(true);
    expect(EXPORTED).toMatch(/plain text: delete it when done/);
    expect(EXPORT_FILE).toBe("hunter-portal-accounts.csv");
  });
});
