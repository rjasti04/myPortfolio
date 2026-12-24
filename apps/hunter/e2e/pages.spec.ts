import type { Application } from "@/api/types";
import {
  applications,
  automationStatus,
  CLAIMS,
  copyFile,
  detail,
  experiment,
  job,
  knownBoard,
  linkedInText,
  MAIL,
  mailMessage,
  outreach,
  portalAccount,
  portalAccounts,
  portalStatus,
  posting,
  profile,
  resumeFile,
  search,
  setup,
  sponsors,
  tailored,
  translation,
} from "../tests/stand-in";
import { accessibilityProblems, API, answer, expect, type Page, SAVED_SEARCHES, serve, test } from "./support";

const PAGES = [
  ["", "9 things need you"],
  ["jobs", "Jobs"],
  ["jobs/job-4", "Staff Data Engineer"],
  ["resumes", "Resumes"],
  ["insights", "Insights"],
  ["profile", "Profile"],
  ["answers", "Answers"],
  ["searches", "Searches"],
  ["email", "Email"],
  ["vault", "Vault"],
  ["nowhere", "There is no such page"],
] as const;

const heading = (page: Page, name: string) => page.getByRole("heading", { level: 1, name });
/** How far the page can be scrolled sideways. */
const sideways = (page: Page) =>
  page.evaluate(() => {
    window.scrollTo(9999, window.scrollY);
    return window.scrollX;
  });

/** What the job page looks like at other moments than the review. */
const MOMENTS = {
  "a job that needs its text": detail(
    "needs_input",
    { package: null, answers_plan: [], posting: posting({ target: "linkedin" }) },
    { block_reason: "jd_text_required" },
  ),
  "a job that may be submitted": detail("submit_uncertain", { executor: "form_bot" }),
  "a failed job": detail("failed", { allowed_actions: ["tailor", "skip"] }),
  "an offer": detail("offer", {}, { ghosted: true }),
};

for (const theme of ["light", "dark"]) {
  test(`every page is accessible, ${theme}`, async ({ page, problems }) => {
    await page.addInitScript((value) => localStorage.setItem("theme", value), theme);
    for (const [path, name] of PAGES) {
      await page.goto(path);
      await expect(heading(page, name)).toBeVisible();
      await expect(page.locator("html")).toHaveAttribute("data-theme", theme);
      expect(await accessibilityProblems(page), path).toEqual([]);
    }
    expect(problems).toEqual([]);
  });

  test(`the job page is accessible at every moment, ${theme}`, async ({ page, problems }) => {
    await page.addInitScript((value) => localStorage.setItem("theme", value), theme);
    for (const [name, json] of Object.entries(MOMENTS)) {
      await serve(page, "/hunter/applications/job-4", json);
      await page.goto("jobs/job-4");
      await expect(page.getByRole("heading", { name: "Next step" })).toBeVisible();
      expect(await accessibilityProblems(page), name).toEqual([]);
    }
    expect(problems).toEqual([]);
  });

  test(`what opens on a page is accessible, ${theme}`, async ({ page, problems, isMobile }) => {
    await page.addInitScript((value) => localStorage.setItem("theme", value), theme);
    await page.goto("");
    await page.getByRole("button", { name: /^Draft a follow-up/ }).click();
    expect(await accessibilityProblems(page), "a dialog").toEqual([]);
    await page.keyboard.press("Escape");

    await page.goto("jobs");
    await page.getByRole("button", { name: isMobile ? "Filters" : "More filters" }).click();
    await page.getByRole("button", { name: "Board" }).click();
    expect(await accessibilityProblems(page), "the board, with all filters").toEqual([]);
    await page
      .getByRole("button", { name: /^Move / })
      .first()
      .click();
    await expect(page.getByRole("menu")).toBeVisible();
    expect(await accessibilityProblems(page), "a menu").toEqual([]);
    await page.keyboard.press("Escape");

    await page.goto("jobs/job-4");
    await page.getByRole("button", { name: "Edit headline" }).click();
    for (const fold of await page.locator("summary").all()) await fold.click();
    await expect(page.getByRole("combobox", { name: "Base resume" })).toBeVisible();
    expect(await accessibilityProblems(page), "the job, with all of it open").toEqual([]);

    const changed = { package: tailored({ package_sha256: "b".repeat(64), unverified_claims: CLAIMS }) };
    await serve(page, "/hunter/applications/job-4", detail("ready_for_review", changed));
    await page.getByRole("button", { name: "Refresh" }).filter({ visible: true }).click();
    await expect(page.getByText(/^This package changed since you opened it/)).toBeVisible();
    expect(await accessibilityProblems(page), "a package that changed").toEqual([]);

    if (isMobile) {
      await page.getByRole("button", { name: "More", exact: true }).click();
      expect(await accessibilityProblems(page), "the sheet").toEqual([]);
    }
    expect(problems).toEqual([]);
  });

  test(`Resumes and Insights are accessible with all of them open, ${theme}`, async ({ page, problems }) => {
    await page.addInitScript((value) => localStorage.setItem("theme", value), theme);
    await serve(
      page,
      "/hunter/translations",
      translation({ passed: false, check_result: { passed: false, length_ratio: 3 } }),
    );
    await serve(page, "/hunter/linkedin-text", linkedInText());
    await page.goto("resumes");
    await expect(heading(page, "Resumes")).toBeVisible();
    await page.getByRole("button", { name: "Rename Data roles 2026" }).click();
    for (const fold of await page.locator("summary").all()) await fold.click();
    await page.getByRole("radio", { name: "Text I paste" }).check();
    await page.getByRole("textbox", { name: "Text to translate" }).fill("Data engineer");
    await page.getByRole("button", { name: "Translate", exact: true }).click();
    await expect(page.getByRole("heading", { name: "Translation into Spanish" })).toBeVisible();
    await page.getByRole("button", { name: "Write LinkedIn text" }).click();
    await expect(page.getByRole("heading", { name: "Your LinkedIn text" })).toBeVisible();
    for (const fold of await page.locator("details:not([open]) > summary").all()) await fold.click();
    expect(await accessibilityProblems(page), "resumes, with all of it open").toEqual([]);

    await page.goto("insights");
    await expect(page.getByRole("region", { name: "Funnel" })).toBeVisible();
    await expect(page.getByRole("region", { name: /^Retargeting suggestions/ })).toBeVisible();
    expect(await accessibilityProblems(page), "insights").toEqual([]);
    await page.getByRole("button", { name: "Custom" }).click();
    await expect(page.getByRole("dialog", { name: "Custom range" })).toBeVisible();
    expect(await accessibilityProblems(page), "the custom range").toEqual([]);
    expect(problems).toEqual([]);
  });

  test(`Profile and Answers are accessible with all of them open, ${theme}`, async ({ page, problems }) => {
    await page.addInitScript((value) => localStorage.setItem("theme", value), theme);
    await serve(page, "/hunter/automation/status", automationStatus({ effective_mode: "review_each" }));
    await serve(page, "/hunter/profile", profile({ apply_mode: "review_each" }));
    await page.goto("profile");
    await expect(page.getByRole("button", { name: "Save profile" })).toBeVisible();
    for (const fold of await page.locator("details:not([open]) > summary").all()) await fold.click();
    await page.getByRole("textbox", { name: "City" }).fill("Austin, TX");
    await expect(page.getByText(/^You have unsaved changes/)).toBeVisible();
    expect(await accessibilityProblems(page), "profile, with all of it open and an edit").toEqual([]);
    await page.getByRole("radio", { name: /^Auto \(everything\)/ }).check();
    await expect(page.getByRole("dialog", { name: "Turn on automatic submission?" })).toBeVisible();
    expect(await accessibilityProblems(page), "the terms").toEqual([]);
    await page.keyboard.press("Escape");

    await page.goto("answers");
    await page.getByRole("button", { name: "Show answer: Veteran Status" }).click();
    await expect(page.getByRole("group", { name: "Veteran Status" })).toBeVisible();
    expect(await accessibilityProblems(page), "answers, with a special one shown").toEqual([]);
    expect(problems).toEqual([]);
  });

  test(`Searches, Email and Vault are accessible with their forms open, ${theme}`, async ({ page, problems }) => {
    await page.addInitScript((value) => localStorage.setItem("theme", value), theme);
    await page.goto("searches");
    await expect(heading(page, "Searches")).toBeVisible();
    await page.getByText("New search", { exact: true }).click();
    const created = page.getByRole("form", { name: "New search" });
    await created.getByText("Advanced: specific boards").click();
    await created.getByRole("button", { name: "Add a job board" }).click();
    await expect(created.getByRole("group", { name: "Board 1" })).toBeVisible();
    expect(await accessibilityProblems(page), "searches, with New search and its boards open").toEqual([]);
    await page.getByRole("button", { name: "Edit Data roles in Texas" }).click();
    await expect(page.getByRole("form", { name: "Edit Data roles in Texas" })).toBeVisible();
    expect(await accessibilityProblems(page), "searches, with a search being edited").toEqual([]);

    await page.goto("email");
    await expect(page.getByRole("form", { name: "IMAP mailbox" })).toBeVisible();
    expect(await accessibilityProblems(page), "email, not connected, with the IMAP form").toEqual([]);
    await serve(page, "/hunter/mail", MAIL.forwarding);
    await page.goto("email");
    await expect(page.getByRole("button", { name: "Copy forwarding address" })).toBeVisible();
    expect(await accessibilityProblems(page), "email, forwarding").toEqual([]);

    await serve(page, "/hunter/automation/status", portalStatus());
    await page.goto("vault");
    await expect(page.getByRole("heading", { level: 2, name: /^iCIMS automation/ })).toBeVisible();
    await page.getByText("Add a portal account", { exact: true }).click();
    await expect(page.getByRole("button", { name: "Save account" })).toBeVisible();
    await page.getByRole("button", { name: "Rotate the password for Acme Analytics" }).click();
    await expect(page.getByRole("form", { name: "Rotate the password for Acme Analytics" })).toBeVisible();
    expect(await accessibilityProblems(page), "vault, with consent cards and the forms open").toEqual([]);
    expect(problems).toEqual([]);
  });
}

test("no page scrolls sideways at 360 pixels, whatever the names", async ({ page }) => {
  const title = "Staff-Platform-Infrastructure-and-Reliability-Engineer-with-a-very-long-name";
  await page.route(`${API}/hunter/applications`, async (route) => {
    const items = ["needs_input", "submitted", "ready_for_review"].map((status) =>
      job({ title, company: title, status, ghosted: true, fit_score: 88 }),
    );
    await answer(route, applications(items));
  });
  await page.setViewportSize({ width: 360, height: 740 });
  await page.goto("");
  await expect(heading(page, "4 things need you")).toBeVisible();
  expect(await sideways(page)).toBe(0);
  await page.goto("jobs");
  await expect(page.getByRole("link", { name: title }).first()).toBeVisible();
  expect(await sideways(page)).toBe(0);
  await page.getByRole("button", { name: "Filters" }).click();
  await page.getByRole("button", { name: "Board" }).click();
  expect(await sideways(page)).toBe(0);

  const [saved] = SAVED_SEARCHES.items as [(typeof SAVED_SEARCHES.items)[0]];
  await serve(page, "/hunter/searches", {
    items: [
      search({
        ...saved,
        name: title,
        criteria: {
          ...saved.criteria,
          roles: [title],
          keywords: [title, title],
          locations: [title],
          boards: [{ ats: "lever", token: title, region: "eu" }],
        },
      }),
    ],
  });
  await serve(page, "/hunter/discovery/status", {
    items: [],
    employer_match: null,
    known_boards: [knownBoard({ company_name: title }), knownBoard({ id: "b2", company_name: null, token: title })],
    search_api: { enabled: true, calls_today: 0, cap: 20 },
  });
  await page.goto("searches");
  await expect(page.getByRole("heading", { level: 3, name: title })).toBeVisible();
  expect(await sideways(page)).toBe(0);
  await page.getByRole("button", { name: `Edit ${title}` }).click();
  await page.getByText("New search", { exact: true }).click();
  for (const fold of await page.locator("details:not([open]) > summary").all()) await fold.click();
  expect(await sideways(page)).toBe(0);

  const address = `${title}@example.com`;
  await serve(page, "/hunter/mail", { ...MAIL.active, address, provider: "imap_app_password" });
  await serve(page, "/hunter/mail/messages", {
    items: [mailMessage({ subject_redacted: title, from_domain: `${title}.example`, excerpt_redacted: title })],
  });
  await page.goto("email");
  await expect(page.getByText(address).first()).toBeVisible();
  expect(await sideways(page)).toBe(0);
  await serve(page, "/hunter/mail", { ...MAIL.forwarding, inbound_address: `${title}@in.example.com` });
  await page.goto("email");
  await expect(page.getByRole("button", { name: "Copy forwarding address" })).toBeVisible();
  expect(await sideways(page)).toBe(0);
  await serve(page, "/hunter/mail", { ...MAIL.none, imap_allowed_hosts: [`${title}.example.com`] });
  await page.goto("email");
  await expect(page.getByRole("form", { name: "IMAP mailbox" })).toBeVisible();
  expect(await sideways(page)).toBe(0);

  await serve(
    page,
    "/hunter/vault/accounts",
    portalAccounts([
      portalAccount({ company_name: title, tenant_host: `${title}.wd5.myworkdayjobs.com`, login_email: address }),
      portalAccount({
        id: "a2",
        vendor: "greenhouse",
        company_name: null,
        tenant_host: null,
        login_email: address,
        username: title,
      }),
    ]),
  );
  await serve(page, "/hunter/automation/status", portalStatus());
  await page.goto("vault");
  await expect(heading(page, "Vault")).toBeVisible();
  await expect(page.getByRole("heading", { level: 2, name: /^Portal accounts/ })).toBeVisible();
  await page.getByText("Add a portal account", { exact: true }).click();
  await page.getByRole("button", { name: `Rotate the password for ${title}`, exact: true }).click();
  expect(await sideways(page)).toBe(0);

  const named = { label: title, filename: `${title}.pdf` };
  await serve(page, "/hunter/documents", {
    items: [
      resumeFile(named),
      resumeFile({ ...named, id: "resume-2", active: false, parsed: false }),
      copyFile({ application: { id: "job-4", title, company: title, status: "ready_for_review" } }),
    ],
  });
  await serve(page, "/hunter/experiments", {
    items: [experiment({ name: title, verdict: "leader", leader_document_id: "resume-1" })],
  });
  await page.goto("resumes");
  await expect(page.getByRole("region", { name: "Experiments" })).toBeVisible();
  await page
    .getByRole("button", { name: `Rename ${title}` })
    .first()
    .click();
  for (const fold of await page.locator("summary").all()) await fold.click();
  expect(await sideways(page)).toBe(0);
  await page.goto("insights");
  await expect(page.getByRole("region", { name: "Funnel" })).toBeVisible();
  expect(await sideways(page)).toBe(0);
  await page.getByRole("button", { name: "Custom" }).click();
  expect(await sideways(page)).toBe(0);
  await page.keyboard.press("Escape");

  await serve(
    page,
    "/hunter/profile",
    profile({ city: title, current_title: title, links: [{ label: title, url: `https://example.com/${title}` }] }),
  );
  await page.goto("profile");
  await expect(page.getByRole("button", { name: "Save profile" })).toBeVisible();
  for (const fold of await page.locator("details:not([open]) > summary").all()) await fold.click();
  expect(await sideways(page)).toBe(0);
  await page.goto("answers");
  await page.getByRole("button", { name: "Show answer: Veteran Status" }).click();
  expect(await sideways(page)).toBe(0);

  const long = tailored({ filename: `${title}.pdf`, target_title: title, unverified_claims: CLAIMS });
  const [claim] = CLAIMS as [(typeof CLAIMS)[0]];
  const everything = detail("ready_for_review", {
    posting: posting({ title, company: title, locations: [title], employer_match_state: "late" }),
    package: {
      ...long,
      unverified_claims: [{ ...claim, text: title }],
      diff: long.diff.map((item) => ({ ...item, text: title })),
    },
    outreach_drafts: outreach({ linkedin_dm: { text: title, word_count: 1 } }),
  });
  await serve(page, "/hunter/applications/job-4", everything);
  await serve(page, "/hunter/sponsors/lookup?application_id=job-4", sponsors({ company: title, employers: [] }));
  await page.goto("jobs/job-4");
  await expect(heading(page, title)).toBeVisible();
  await page.getByRole("button", { name: "Edit headline" }).click();
  for (const fold of await page.locator("summary").all()) await fold.click();
  expect(await sideways(page)).toBe(0);
});

test("a page opens in the theme that the site was left in, and remembers a change", async ({ page }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.goto("");
  await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");
  await page.getByRole("button", { name: "Use light colours" }).filter({ visible: true }).click();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
  await page.reload();
  await expect(page.locator("html")).toHaveAttribute("data-theme", "light");
});

test("all that is there can be reached and read with the keyboard", async ({ page, isMobile }) => {
  test.skip(isMobile, "no keyboard");
  await page.goto("");
  await expect(heading(page, "9 things need you")).toBeVisible();
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: "Skip to the content" })).toBeFocused();
  await page.keyboard.press("Enter");
  await page.keyboard.press("Tab");
  await expect(page.locator("main a, main button").filter({ visible: true }).first()).toBeFocused();

  await page.goto("jobs");
  await page.getByRole("columnheader", { name: "Fit" }).getByRole("button").focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("columnheader", { name: "Fit" }).getByRole("button")).toBeFocused();
  await page.getByRole("button", { name: /^Move Data Platform Engineer/ }).focus();
  await page.keyboard.press("Enter");
  await expect(page.getByRole("menuitem").first()).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("button", { name: /^Move Data Platform Engineer/ })).toBeFocused();
});

test("a dialog keeps the focus and gives it back", async ({ page, isMobile }) => {
  test.skip(isMobile, "no keyboard");
  await serve(page, "/hunter/setup", setup({ complete: true }));
  await page.goto("");
  const draft = page.getByRole("button", { name: /^Draft a follow-up/ });
  await draft.focus();
  await page.keyboard.press("Enter");
  const dialog = page.getByRole("dialog", { name: "Follow-up draft" });
  await expect(dialog).toBeVisible();
  for (let press = 0; press < 12; press += 1) {
    await page.keyboard.press("Tab");
    // The browser's own controls take a turn; the page behind never does.
    expect(
      await page.evaluate(
        () =>
          !document.activeElement ||
          document.activeElement === document.body ||
          Boolean(document.activeElement.closest("dialog")),
      ),
    ).toBe(true);
  }
  await page.keyboard.press("Escape");
  await expect(dialog).toBeHidden();
  await expect(draft).toBeFocused();
});

test("a question that a menu asks gives the focus back to the menu's button", async ({ page, isMobile }) => {
  test.skip(isMobile, "no keyboard");
  await page.goto("jobs");
  const row = page.getByRole("row", { name: /With employer|Submitted/ }).first();
  const move = row.getByRole("button", { name: /^Move / });
  await move.focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: "Rejected" }).press("Enter");
  const question = page.getByRole("alertdialog", { name: "Move to Rejected?" });
  await expect(question.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(question).toBeHidden();
  await expect(move).toBeFocused();
});

test("after a move the next job's button has the focus", async ({ page, isMobile }) => {
  test.skip(isMobile, "no keyboard");
  const jobs = ["One", "Two", "Three"].map((title) => job({ id: title, title, status: "submitted" }));
  const [one, two, three] = jobs as [Application, Application, Application];
  let items = jobs;
  await page.route(`${API}/hunter/applications`, (route) => answer(route, applications(items)));
  await page.route(`${API}/hunter/applications/Two/move`, async (route) => {
    const rejected = { ...two, status: "rejected" };
    items = [one, rejected, three];
    await answer(route, { application: rejected, allowed_actions: ["undo"] });
  });
  await page.goto("jobs");
  await page.getByRole("button", { name: "Move Two" }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("menuitem", { name: "Rejected" }).press("Enter");
  await expect(page.getByRole("button", { name: "Cancel" })).toBeFocused();
  await page.keyboard.press("Tab");
  await page.keyboard.press("Enter");
  await expect(page.getByText("Moved Two to Rejected.")).toBeVisible();
  await expect(page.getByRole("button", { name: "Move Three" })).toBeFocused();
});

test("a job is reviewed and approved with the keyboard alone", async ({ page, isMobile }) => {
  test.skip(isMobile, "no keyboard");
  const approvals = await serve(
    page,
    "/hunter/applications/job-4/approve",
    detail("awaiting_submission", { package: tailored({ unverified_claims: CLAIMS }) }),
  );
  await page.goto("jobs");
  await page.getByRole("link", { name: "Staff Data Engineer" }).first().focus();
  await page.keyboard.press("Enter");
  // The page's name is read out.
  await expect(heading(page, "Staff Data Engineer")).toBeFocused();
  await page.getByRole("button", { name: "Confirm 2 claims first" }).focus();
  await page.keyboard.press("Enter");
  const boxes = page.getByRole("checkbox");
  await expect(boxes.first()).toBeFocused();
  await expect(boxes.first()).toBeInViewport();
  await page.keyboard.press("Space");
  await page.keyboard.press("Tab");
  await expect(boxes.last()).toBeFocused();
  await page.keyboard.press("Space");
  await page.keyboard.press("Control+Enter");
  await expect(page.getByText(/^Approved\. Submit it/)).toBeVisible();
  expect(approvals.map((request) => request.postDataJSON().accepted_claims)).toEqual([["claim-1", "claim-2"]]);
});

test("after a step the focus is at what comes next", async ({ page, isMobile }) => {
  test.skip(isMobile, "no keyboard");
  await serve(page, "/hunter/applications/job-4", detail("awaiting_submission"));
  await serve(page, "/hunter/applications/job-4/applied", detail("submitted"));
  await page.goto("jobs/job-4");
  await page.getByRole("button", { name: "I applied" }).focus();
  await page.keyboard.press("Enter");
  await page.getByRole("button", { name: "Mark applied" }).press("Enter");
  await expect(page.getByText("Marked as applied.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Next step" })).toBeFocused();
});

test("the next step stays in reach while the changes are read", async ({ page, isMobile }) => {
  test.skip(isMobile, "one column");
  await page.goto("jobs/job-4");
  const approve = page.getByRole("button", { name: "Approve" });
  await expect(approve).toBeVisible();
  await page.getByRole("heading", { name: "Outreach" }).scrollIntoViewIfNeeded();
  await page.mouse.wheel(0, 600);
  await expect(approve).toBeInViewport();
});

test("whatever gets the focus is in view, and not behind a bar", async ({ page }) => {
  await page.goto("jobs/job-4");
  await expect(page.getByRole("button", { name: "Approve" })).toBeVisible();
  await page.locator("main a").first().focus();
  const covered: string[] = [];
  for (let press = 0; press < 40; press += 1) {
    const seen = await page.evaluate(() => {
      const at = document.activeElement;
      if (!at?.closest("main")) return null;
      const box = at.getBoundingClientRect();
      const top = document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2);
      return { name: at.textContent, isInView: Boolean(top && (at.contains(top) || top.contains(at))) };
    });
    if (!seen) break;
    if (!seen.isInView) covered.push(String(seen.name));
    await page.keyboard.press("Tab");
  }
  expect(covered).toEqual([]);
  // It got to the end of the page.
  await expect(page.locator("main :focus")).toHaveCount(0);
});
