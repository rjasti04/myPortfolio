import { fireEvent, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { MAX_SKILLS, REGION_CODES } from "@/domain/profile";
import { aiKeys, profile } from "../stand-in";
import { address, heading, open, screen, settle, status, waitFor } from "./page";
import {
  asksBeforeClosing,
  bodyOf,
  KEYS,
  NO_WORKER,
  openProfile,
  part,
  PROFILE,
  SAVE,
  STATUS,
  theForm,
} from "./profile-page";

/* R34: Profile's About you and Pace & budget, and the form they share with How Hunter works
   (ported from `frontend/js/hunter/hunter-profile.js` and `frontend/tests/hunter-profile.test.js`). */

const saveButton = () => screen.getByRole("button", { name: "Save profile" });
const field = (name: string) => screen.getByLabelText(name) as HTMLInputElement;

describe("the page", () => {
  it("has four parts, each with its heading and address, and AI model outside the one form", async () => {
    await openProfile();
    expect(screen.getAllByRole("heading", { level: 2 }).map(({ textContent }) => textContent)).toEqual([
      "About you",
      "How Hunter works",
      "Pace & budget",
      "AI model",
    ]);
    expect(screen.getAllByRole("form")).toHaveLength(1);
    expect(theForm()).toContainElement(screen.getByRole("region", { name: "Pace & budget" }));
    expect(theForm()).not.toContainElement(screen.getByRole("region", { name: "AI model" }));
    expect(screen.getByRole("region", { name: "About you" })).toHaveAttribute("id", "about");
    expect(screen.getByRole("region", { name: "How Hunter works" })).toHaveAttribute("id", "automation");
    expect(screen.getByRole("region", { name: "AI model" })).toHaveAttribute("id", "ai-model");
  });

  it("opens at the part its address names", async () => {
    await openProfile({}, "/profile#pace");
    await waitFor(() => expect(screen.getByRole("heading", { level: 2, name: "Pace & budget" })).toHaveFocus());
    expect(address()).toBe("/hunter/profile#pace");
  });

  it("says when the profile cannot be read, and asks again", async () => {
    const { user, to, routes } = await open("/profile", {
      [PROFILE]: status(500),
      [STATUS]: NO_WORKER,
      [KEYS]: aiKeys(),
    });
    await heading("Profile");
    expect(await screen.findByText("Your profile could not be loaded.")).toBeVisible();
    routes[PROFILE] = profile();
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("button", { name: "Save profile" })).toBeVisible();
    expect(to(PROFILE)).toHaveLength(2);
  });
});

describe("the mode picker", () => {
  it("offers the Phase 1 modes, and the automatic ones disabled under “Coming later (Phase 2)”", async () => {
    await openProfile();
    const later = screen.getByRole("group", { name: "Coming later (Phase 2)" });
    const autos = within(later).getAllByRole("radio");
    expect(autos.map((radio) => (radio as HTMLInputElement).value)).toEqual(["auto_strong", "auto_all", "autonomous"]);
    for (const radio of autos) expect(radio).toBeDisabled();
    expect(within(later).getAllByText("Phase 2")).toHaveLength(3);
    for (const mode of profile().available_modes) {
      expect(document.getElementById(`mode-${mode}`)).toBeEnabled();
    }
    expect(screen.getByRole("radio", { name: "Copilot" })).toBeChecked();
    expect(screen.getByRole("radio", { name: "Copilot" })).toHaveAccessibleDescription(
      "Hunter prepares; you review and submit everything yourself.",
    );
    expect(screen.getByRole("radio", { name: /^Autonomous \(even unconfirmed claims\)/ })).toHaveAccessibleDescription(
      "Submits fits at or above your auto minimum, even with unconfirmed L3 claims. Every claim sent is logged on the application.",
    );
  });

  it("says a 409 phase_unavailable in words", async () => {
    const { user, to } = await openProfile({ [SAVE]: status(409, "phase_unavailable") });
    await user.click(screen.getByRole("radio", { name: "Review each" }));
    await user.click(saveButton());

    expect(await screen.findByRole("alert")).toHaveTextContent(/Phase 2/);
    expect(bodyOf(to(SAVE))).toMatchObject({ apply_mode: "review_each", regions: ["US"] });
  });
});

describe("the form", () => {
  it("sends every field as the old page did, with no AI budget, retry cadence or token limits", async () => {
    const { user, to } = await openProfile({ [SAVE]: profile() });
    expect(document.querySelector('[name="ai_daily_budget_usd"]')).toBeNull();
    expect(document.querySelector('[name="enrich_retry_minutes"]')).toBeNull();
    expect(document.querySelector('[name="parse_max_tokens"]')).toBeNull();
    expect(document.querySelector('[name="tailor_max_tokens"]')).toBeNull();
    expect(screen.queryByText(/Auto-fill retry every/)).toBeNull();

    await user.clear(field("Phone"));
    await user.type(field("Phone"), "+1 (617) 555-0199");
    await user.clear(field("Preferred name"));
    await user.click(saveButton());
    await screen.findByText("Profile saved.");

    expect(bodyOf(to(SAVE))).toEqual({
      legal_first_name: "Sam",
      legal_middle_name: null,
      legal_last_name: "Rivera",
      preferred_name: null,
      contact_email: "sam@example.com",
      phone_e164: "+16175550199",
      city: "Austin",
      region: "TX",
      postal_code: "78701",
      current_employer: "Northwind",
      current_title: "Data Engineer",
      country: "US",
      links: [{ label: "GitHub", url: "https://github.com/example" }],
      regions: ["US"],
      skills_inventory: [{ name: "SQL", years: 6, level: "expert" }],
      apply_mode: "copilot",
      job_checking_enabled: true,
      auto_enrich_enabled: false,
      default_rewrite_level: 1,
      preferred_format: "pdf",
      cover_letter_mode: "when_required",
      auto_min_fit_score: 70,
      jobs_per_day_searches: 10,
      jobs_per_day_alerts: 10,
      enrich_batch_size: 20,
      ghost_after_days: 21,
      follow_up_after_days: 7,
      pace_max_per_day: 5,
      pace_min_interval_minutes: 60,
      per_company_cap_30d: 2,
      max_open_per_company: 3,
      max_ready_backlog: 20,
      pace_active_start_min: 540,
      pace_active_end_min: 1020,
      pace_timezone: "America/Chicago",
      pace_active_days: 31,
    });
  });

  it("sends Job intake and the master switch as changed", async () => {
    const { user, to } = await openProfile({ [SAVE]: profile() });
    const how = part("How Hunter works");
    expect(how.getByRole("heading", { name: "Job intake" })).toBeVisible();
    const searches = how.getByLabelText("Jobs per day from searches");
    expect(searches).toHaveValue(10);
    await user.clear(searches);
    await user.type(searches, "15");
    await user.clear(how.getByLabelText("Auto-fill batch size"));
    await user.type(how.getByLabelText("Auto-fill batch size"), "25");
    await user.click(how.getByRole("checkbox", { name: "Auto-fill details automatically" }));
    await user.click(how.getByRole("checkbox", { name: "Check for new jobs (Master switch)" }));
    await user.click(saveButton());
    await screen.findByText("Profile saved.");

    expect(bodyOf(to(SAVE))).toMatchObject({
      jobs_per_day_searches: 15,
      enrich_batch_size: 25,
      auto_enrich_enabled: true,
      job_checking_enabled: false,
    });
  });

  it("keeps the windows in Pace & budget, and the pace limits under “Pace and limits”", async () => {
    await openProfile();
    const pace = part("Pace & budget");
    expect(pace.getByLabelText("Mark as no reply after (days)")).toHaveAccessibleDescription(
      "An application with no answer after 21 days is marked as no reply. 7 to 180.",
    );
    expect(pace.getByLabelText("Suggest a follow-up after (days)")).toHaveValue(7);
    expect(pace.queryByText(/Phase 2/)).toBeNull();
    const limits = within(pace.getByRole("region", { name: "Pace and limits" }));
    for (const name of [
      "Applications per day",
      "Minutes between applications",
      "Active from",
      "Active until",
      "Time zone",
      "Applications per company in 30 days",
      "Open applications per company",
      "Ready-to-submit backlog",
    ]) {
      expect(limits.getByLabelText(name)).toBeEnabled();
    }
    expect(limits.getByLabelText("Active from")).toHaveValue("09:00");
    expect(limits.getByLabelText("Active until")).toHaveValue("17:00");
    expect(limits.getAllByRole("checkbox").map((box) => (box as HTMLInputElement).checked)).toEqual([
      true,
      true,
      true,
      true,
      true,
      false,
      false,
    ]);
    expect(limits.getByText(/^Next submission slot: /)).toBeVisible();
    expect(limits.getByText("Submitted automatically today: 2 of 5.")).toBeVisible();
  });

  it("offers the time zone with the profile's own among them, and the country from a list", async () => {
    await openProfile({ [PROFILE]: profile({ pace_timezone: "Etc/GMT+5", pace_active_end_min: 1440 }) });
    const zone = field("Time zone") as unknown as HTMLSelectElement;
    expect(zone.tagName).toBe("SELECT");
    expect(zone).toHaveValue("Etc/GMT+5");
    expect([...zone.options].some(({ value }) => value === "America/New_York")).toBe(true);
    expect(field("Active until")).toHaveValue("23:59");
    const country = field("Country") as unknown as HTMLSelectElement;
    expect(country).toHaveValue("US");
    expect(country.options[0]).toHaveTextContent("Not set");
    expect([...country.options].some(({ value }) => value === "GB")).toBe(true);
  });

  it("sends the end of the day as 1440, and needs one active day", async () => {
    const { user, to } = await openProfile({ [SAVE]: profile() });
    fireEvent.change(field("Active until"), { target: { value: "23:59" } });
    for (const day of ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"]) {
      await user.click(screen.getByRole("checkbox", { name: day }));
    }
    await user.click(saveButton());
    expect(to(SAVE)).toHaveLength(0);
    expect(screen.getAllByText("Choose at least one active day.").length).toBeGreaterThan(0);
    expect(screen.getByRole("checkbox", { name: "Monday" })).toHaveFocus();

    await user.click(screen.getByRole("checkbox", { name: "Sunday" }));
    await user.click(saveButton());
    await screen.findByText("Profile saved.");
    expect(bodyOf(to(SAVE))).toMatchObject({ pace_active_days: 64, pace_active_end_min: 1440 });
  });

  it("says why Hunter is paused in words, from the profile when the status cannot be read", async () => {
    await openProfile({
      [PROFILE]: profile({ paused_at: "2026-10-01T12:00:00Z", paused_reason: "account_inactive" }),
      [STATUS]: status(500),
    });
    const how = part("How Hunter works");
    expect(how.getByText(/^Paused since .+: this account lost its staff role\.$/)).toBeVisible();
    expect(how.queryByText(/account_inactive/)).toBeNull();
    expect(how.queryByRole("button", { name: "Resume" })).toBeNull();
    // A warning never alerts.
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("marks the field a 422 names, and says why beside it", async () => {
    const { user } = await openProfile({
      [SAVE]: status(422, [{ loc: ["body", "phone_e164"], msg: "String should match pattern" }]),
    });
    await user.clear(field("Phone"));
    await user.type(field("Phone"), "617 555");
    await user.click(saveButton());

    await waitFor(() => expect(field("Phone")).toHaveAttribute("aria-invalid", "true"));
    expect(field("Phone")).toHaveAccessibleDescription(/String should match pattern/);
    expect(field("Phone")).toHaveFocus();
    expect(screen.getByText("Check Phone: String should match pattern.")).toBeVisible();
    // Typing again takes the server's word away.
    await user.type(field("Phone"), "0");
    expect(field("Phone")).not.toHaveAttribute("aria-invalid");
  });
});

describe("unsaved edits", () => {
  it("stay while the user goes elsewhere in the app, the page says so, and the tab asks before closing", async () => {
    const { user } = await openProfile();
    expect(screen.queryByText(/You have unsaved changes/)).toBeNull();
    expect(asksBeforeClosing()).toBe(false);

    await user.clear(field("City"));
    await user.type(field("City"), "Boston");
    expect(screen.getByText(/You have unsaved changes/)).toBeVisible();
    expect(asksBeforeClosing()).toBe(true);

    await user.click(screen.getAllByRole("link", { name: /^Jobs/ })[0] as HTMLElement);
    await heading("Jobs");
    // Still asks from another page: the edits wait there.
    expect(asksBeforeClosing()).toBe(true);
    await user.click(screen.getAllByRole("link", { name: /^Profile/ })[0] as HTMLElement);
    await heading("Profile");
    expect(await screen.findByLabelText("City")).toHaveValue("Boston");
    expect(screen.getByText(/You have unsaved changes/)).toBeVisible();
  });

  it("go only when Discard is confirmed", async () => {
    const { user } = await openProfile();
    await user.clear(field("City"));
    await user.type(field("City"), "Boston");

    await user.click(screen.getByRole("button", { name: "Discard changes" }));
    const question = within(screen.getByRole("alertdialog", { name: "Discard changes?" }));
    expect(question.getByText("Discard your unsaved changes?")).toBeVisible();
    await user.click(question.getByRole("button", { name: "Cancel" }));
    expect(field("City")).toHaveValue("Boston");

    await user.click(screen.getByRole("button", { name: "Discard changes" }));
    await user.click(
      within(screen.getByRole("alertdialog", { name: "Discard changes?" })).getByRole("button", {
        name: "Discard changes",
      }),
    );
    expect(field("City")).toHaveValue("Austin");
    expect(screen.queryByText(/You have unsaved changes/)).toBeNull();
    expect(asksBeforeClosing()).toBe(false);
  });

  it("go once saved, and the pace preview is asked again", async () => {
    const { user, to } = await openProfile({ [SAVE]: profile({ city: "Boston" }) });
    const statusAsked = to(STATUS).length;
    await user.clear(field("City"));
    await user.type(field("City"), "Boston");
    await user.click(saveButton());

    expect(await screen.findByText("Profile saved.")).toBeVisible();
    expect(field("City")).toHaveValue("Boston");
    expect(screen.queryByText(/You have unsaved changes/)).toBeNull();
    expect(asksBeforeClosing()).toBe(false);
    await waitFor(() => expect(to(STATUS).length).toBeGreaterThan(statusAsked));
  });
});

describe("the skills inventory", () => {
  const INVENTORY = [
    { name: "Kafka", years: 6, level: "expert" as const },
    { name: "Flink", years: null, level: null },
  ];
  const rows = () => within(screen.getByRole("group", { name: "Skills inventory" })).queryAllByRole("listitem");
  const nameIn = (row: HTMLElement) => within(row).getByLabelText("Skill");

  it("draws each skill as a row of name, years and level", async () => {
    await openProfile({ [PROFILE]: profile({ skills_inventory: INVENTORY }) });
    const [kafka, flink] = rows() as [HTMLElement, HTMLElement];
    expect(rows()).toHaveLength(2);
    expect(nameIn(kafka)).toHaveValue("Kafka");
    expect(nameIn(kafka)).toHaveAttribute("maxlength", "80");
    const years = within(kafka).getByLabelText("Years");
    expect(years).toHaveValue(6);
    expect([years.getAttribute("min"), years.getAttribute("max"), years.getAttribute("step")]).toEqual([
      "0",
      "60",
      "0.5",
    ]);
    const level = within(kafka).getByLabelText("Level") as HTMLSelectElement;
    expect(level).toHaveValue("expert");
    expect([...level.options].map(({ value }) => value)).toEqual(["", "familiar", "proficient", "expert"]);
    expect(within(flink).getByLabelText("Years")).toHaveValue(null);
    expect(within(flink).getByLabelText("Level")).toHaveValue("");
  });

  it("adds a row with the focus on its name, removes one, and sends [{name, years?, level?}] without blank rows", async () => {
    const { user, to } = await openProfile({ [PROFILE]: profile({ skills_inventory: INVENTORY }), [SAVE]: profile() });
    const add = screen.getByRole("button", { name: "Add skill" });
    await user.click(add);
    expect(rows()).toHaveLength(3);
    await waitFor(() => expect(nameIn(rows()[2] as HTMLElement)).toHaveFocus());
    await user.type(nameIn(rows()[2] as HTMLElement), "  Spark  ");
    await user.type(within(rows()[2] as HTMLElement).getByLabelText("Years"), "2.5");
    await user.click(add);
    expect(rows()).toHaveLength(4);

    const remove = within(rows()[1] as HTMLElement).getByRole("button", { name: "Remove Flink" });
    await user.click(remove);
    expect(rows()).toHaveLength(3);
    await waitFor(() => expect(nameIn(rows()[1] as HTMLElement)).toHaveFocus());

    await user.click(saveButton());
    await screen.findByText("Profile saved.");
    expect(bodyOf(to(SAVE)).skills_inventory).toEqual([
      { name: "Kafka", years: 6, level: "expert" },
      { name: "Spark", years: 2.5 },
    ]);
  });

  it(`stops at ${MAX_SKILLS} rows, and removing one lets another in`, async () => {
    const full = Array.from({ length: MAX_SKILLS }, (_, at) => ({ name: `Skill ${at}`, years: null, level: null }));
    const { user } = await openProfile({ [PROFILE]: profile({ skills_inventory: full }) });
    const add = screen.getByRole("button", { name: "Add skill" });
    expect(rows()).toHaveLength(MAX_SKILLS);
    expect(add).toBeDisabled();
    expect(add).toHaveAccessibleDescription(
      "You have listed the most skills Hunter keeps (200). Remove one to add another.",
    );
    await user.click(screen.getByRole("button", { name: "Remove Skill 0" }));
    expect(add).toBeEnabled();
    expect(add).toHaveAccessibleDescription("Up to 200 skills. Rows with no name are not saved.");
    await user.click(add);
    expect(rows()).toHaveLength(MAX_SKILLS);
    expect(add).toBeDisabled();
  });

  it("needs a name once a row holds years, and Save waits for it", async () => {
    const { user, to } = await openProfile({ [PROFILE]: profile({ skills_inventory: [] }) });
    await user.click(screen.getByRole("button", { name: "Add skill" }));
    const row = rows()[0] as HTMLElement;
    await user.type(within(row).getByLabelText("Years"), "3");
    expect(nameIn(row)).toBeRequired();
    expect(within(row).getByText("This field is required.")).toBeVisible();
    await user.click(saveButton());

    expect(to(SAVE)).toHaveLength(0);
    await waitFor(() => expect(nameIn(row)).toHaveFocus());
    expect(nameIn(row)).toHaveAttribute("aria-invalid", "true");
    expect(nameIn(row)).toHaveAccessibleDescription("This field is required.");
  });
});

describe("where you apply", () => {
  const trigger = () => screen.getByRole("button", { name: /^Where you apply/ });
  const listbox = () => screen.getByRole("listbox", { name: "Where you apply" });
  const option = (name: string | RegExp) => within(listbox()).getByRole("option", { name, hidden: true });
  const chips = () =>
    within(screen.queryByRole("list", { name: "Chosen" }) ?? document.createElement("ul"))
      .queryAllByRole("listitem")
      .map(({ textContent }) => textContent);

  it("lists the region groups first, then the countries by name, in a listbox of several", async () => {
    const { user } = await openProfile();
    expect(trigger()).toHaveAccessibleName("Where you apply 1 of 20 chosen");
    expect(trigger()).toHaveAccessibleDescription("Decides which application questions Answers asks you. Up to 20.");
    await user.click(trigger());
    expect(listbox()).toHaveAttribute("aria-multiselectable", "true");
    const options = within(listbox()).getAllByRole("option");
    expect(options).toHaveLength(REGION_CODES.length);
    expect(options.slice(0, 4).map((node) => node.dataset.value)).toEqual(["REMOTE", "EU", "EEA", "LATAM"]);
    const names = options.slice(4).map(({ textContent }) => textContent ?? "");
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
    expect(option("United States")).toHaveAttribute("aria-selected", "true");
  });

  it("filters by name or by code, and says when nothing matches", async () => {
    const { user } = await openProfile();
    await user.click(trigger());
    const search = screen.getByRole("searchbox", { name: "Search places by name or code" });
    expect(search).toHaveFocus();
    await user.type(search, "kingdom");
    expect(
      within(listbox())
        .getAllByRole("option")
        .map(({ textContent }) => textContent),
    ).toEqual(["United Kingdom"]);
    await user.clear(search);
    await user.type(search, "de");
    expect(option("Germany")).toBeInTheDocument();
    await user.clear(search);
    await user.type(search, "zzzz");
    expect(screen.getByText("No matches.")).toBeVisible();
    await user.clear(search);
    expect(within(listbox()).getAllByRole("option")).toHaveLength(REGION_CODES.length);
  });

  it("picks and drops by click, shows a chip for each, and a chip removes its own", async () => {
    const { user, to } = await openProfile({ [SAVE]: profile() });
    expect(chips()).toEqual(["United States"]);
    await user.click(trigger());
    await user.click(option("United Kingdom"));
    await user.click(option("European Union"));
    expect(option("United Kingdom")).toHaveAttribute("aria-selected", "true");
    expect(chips()).toEqual(["European Union", "United Kingdom", "United States"]);
    await user.click(option("United Kingdom"));
    expect(option("United Kingdom")).toHaveAttribute("aria-selected", "false");

    await user.click(screen.getByRole("button", { name: "Remove United States" }));
    expect(chips()).toEqual(["European Union"]);
    expect(screen.getByRole("button", { name: "Remove European Union" })).toHaveFocus();

    await user.click(saveButton());
    await screen.findByText("Profile saved.");
    expect(bodyOf(to(SAVE)).regions).toEqual(["EU"]);
  });

  it("stops at 20: the rest cannot be chosen, and a line says why, until one is removed", async () => {
    const twenty = REGION_CODES.slice(0, 20);
    const outside = REGION_CODES[20] as string;
    const { user, to } = await openProfile({ [PROFILE]: profile({ regions: twenty }), [SAVE]: profile() });
    await user.click(trigger());
    const byCode = (code: string) => listbox().querySelector(`[data-value="${code}"]`) as HTMLElement;
    expect(byCode(outside)).toHaveAttribute("aria-disabled", "true");
    expect(listbox()).toHaveAccessibleDescription("You can choose up to 20 places. Remove one to add another.");
    await user.click(byCode(outside));
    expect(byCode(outside)).toHaveAttribute("aria-selected", "false");
    await user.click(byCode(twenty[0] as string));
    expect(byCode(outside)).not.toHaveAttribute("aria-disabled");
    await user.click(byCode(outside));
    await user.click(saveButton());
    await screen.findByText("Profile saved.");
    const sent = bodyOf(to(SAVE)).regions as string[];
    expect(sent).toHaveLength(20);
    expect([...sent].sort()).toEqual([...twenty.slice(1), outside].sort());
  });

  it("works from the keyboard, and Enter in the search never sends the form", async () => {
    const { user, to } = await openProfile();
    trigger().focus();
    await user.keyboard("{Enter}");
    expect(trigger()).toHaveAttribute("aria-expanded", "true");
    const search = screen.getByRole("searchbox", { name: "Search places by name or code" });
    expect(search).toHaveFocus();
    await user.keyboard("{ArrowDown}");
    const options = within(listbox()).getAllByRole("option");
    const first = options[0] as HTMLElement;
    expect(first).toHaveFocus();
    await user.keyboard(" ");
    expect(first).toHaveAttribute("aria-selected", "true");
    await user.keyboard("{Enter}");
    expect(first).toHaveAttribute("aria-selected", "false");
    await user.keyboard("{ArrowUp}");
    expect(options.at(-1)).toHaveFocus();
    await user.keyboard("{Home}");
    expect(first).toHaveFocus();
    await user.keyboard("{Escape}");
    expect(trigger()).toHaveAttribute("aria-expanded", "false");
    expect(trigger()).toHaveFocus();

    await user.keyboard("{Enter}");
    await user.type(screen.getByRole("searchbox"), "germany{Enter}");
    expect(option("Germany")).toHaveAttribute("aria-selected", "true");
    await settle();
    expect(to(SAVE)).toHaveLength(0);
  });
});

describe("checking as the user types", () => {
  it("says what is wrong with a number while it is typed, with the field, and stops once it is right", async () => {
    const { user } = await openProfile();
    const pace = field("Minutes between applications");
    await user.clear(pace);
    await user.type(pace, "1");
    expect(pace).toHaveAttribute("aria-invalid", "true");
    expect(pace).toHaveAccessibleDescription("Must be at least 15.");
    await user.type(pace, "5");
    expect(pace).not.toHaveAttribute("aria-invalid");
    expect(pace).not.toHaveAccessibleDescription();

    const fit = field("Minimum fit score for Auto (strong fits)");
    await user.clear(fit);
    await user.type(fit, "101");
    expect(screen.getByText("Must be at most 100.")).toBeVisible();
  });

  it("holds Save while a field is wrong, and gives that field the focus", async () => {
    const { user, to } = await openProfile({ [SAVE]: profile() });
    const pace = field("Minutes between applications");
    await user.clear(pace);
    await user.type(pace, "1");
    await user.click(saveButton());

    expect(to(SAVE)).toHaveLength(0);
    await waitFor(() => expect(pace).toHaveFocus());
    expect(screen.getByText("Fix the highlighted fields before saving.")).toBeVisible();

    await user.clear(field("Contact email"));
    await user.type(field("Contact email"), "sam@");
    expect(screen.getByText("Enter a full email address.")).toBeVisible();
  });

  it("takes 0 jobs a day from email alerts, and sends it", async () => {
    const { user, to } = await openProfile({ [SAVE]: profile() });
    const alerts = field("Jobs per day from email alerts");
    expect(alerts).toHaveAttribute("min", "0");
    expect(alerts).toHaveAccessibleDescription("0 to 50; 0 turns alert capture off.");
    await user.clear(alerts);
    await user.type(alerts, "0");
    expect(alerts).not.toHaveAttribute("aria-invalid");
    await user.click(saveButton());
    await screen.findByText("Profile saved.");
    expect(bodyOf(to(SAVE)).jobs_per_day_alerts).toBe(0);
  });
});
