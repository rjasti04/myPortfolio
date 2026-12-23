import { within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { CatalogQuestion, NewAnswer, StoredAnswer } from "@/api/types";
import { profile, question, storedAnswer } from "../stand-in";
import { address, heading, open, type Sent, screen, settle, status, waitFor } from "./page";

/*
 * R37, ported from `frontend/tests/hunter-answers.test.js`. The catalog mirrors
 * `server/services/hunter/question_catalog.json`, phrasings and notes trimmed; `core` is what
 * `GET /hunter/catalog` adds from `CORE_QUESTION_KEYS`.
 */

const NOTES: Record<string, string> = {
  work_auth_us: "This yes/no question is lawful before an offer.",
  needs_sponsorship_now: "Employers can lawfully ask this.",
  protected_veteran_status: "Covered federal contractors must invite this pre-offer under VEVRAA (41 CFR 60-300.42).",
  skills_list: "Workday My Experience has a Skills typeahead.",
  desired_employment_type: "Also a bot search filter.",
  arbitration_agreement_acknowledgement: "This is a binding contract and is generally enforceable under the FAA.",
};

const asked = (key: string, patch: Partial<CatalogQuestion>) => question({ key, notes: NOTES[key] ?? null, ...patch });

const VETERAN = "Veteran Status";
const VETERAN_OPTIONS = [
  "I identify as one or more of the classifications of protected veteran",
  "I am not a protected veteran",
  "I don't wish to answer",
];
const WORK_AUTH = "Are you legally authorized to work in the United States?";
const SPONSORSHIP = "Do you now require sponsorship for an employment visa (e.g., H-1B)?";
const EMPLOYMENT = "What type of employment are you seeking?";
const ARBITRATION =
  "I agree that any claims arising from my application or employment will be resolved by final and binding arbitration";

const QUESTIONS: CatalogQuestion[] = [
  asked("skills_list", {
    category: "experience_skills",
    typical_phrasings: ["Skills"],
    answer_type: "multi_select",
    voluntary: true,
  }),
  asked("work_auth_us", {
    category: "work_authorization",
    typical_phrasings: [WORK_AUTH],
    answer_type: "boolean",
    sensitivity: "personal",
    truth_critical: true,
    options: ["Yes", "No"],
    regions: ["US"],
    core: true,
  }),
  asked("needs_sponsorship_now", {
    category: "work_authorization",
    typical_phrasings: [SPONSORSHIP],
    answer_type: "boolean",
    sensitivity: "personal",
    truth_critical: true,
    options: ["Yes", "No"],
    regions: ["US"],
    core: true,
  }),
  asked("protected_veteran_status", {
    category: "eeo_self_id",
    typical_phrasings: [VETERAN],
    answer_type: "single_select",
    sensitivity: "special_category",
    voluntary: true,
    default_mode: "decline",
    options: VETERAN_OPTIONS,
    regions: ["US"],
    core: true,
  }),
  asked("desired_employment_type", {
    category: "logistics_availability",
    typical_phrasings: [EMPLOYMENT],
    answer_type: "multi_select",
    options: ["Full-time", "Part-time", "Contract", "Contract-to-hire", "Temporary", "Internship", "Seasonal"],
  }),
  asked("arbitration_agreement_acknowledgement", {
    category: "consent_attestation",
    typical_phrasings: [ARBITRATION],
    answer_type: "boolean",
    options: ["I agree", "I do not agree"],
    regions: ["US"],
  }),
];

const CATALOG = { version: "2026-10", count: QUESTIONS.length, regions: ["US"], questions: QUESTIONS };
const CATALOG_US = "GET /hunter/catalog?regions=US";
const PUT = (key: string) => `PUT /hunter/answers/${key}`;

/** A PUT comes back as the row it stores, as `answers.put_answer` does. */
const echo = ({ route, json }: Sent): StoredAnswer => {
  const body = json as NewAnswer;
  return storedAnswer({
    question_key: decodeURIComponent(route.split("/").pop() as string),
    answer_mode: body.answer_mode,
    value_kind: body.value_kind,
    value: body.value ?? null,
  });
};

const yes = (question_key: string) => storedAnswer({ question_key, value: "Yes" });

/** Opens Answers on one category of the rest. */
async function openOn(name: string, items: StoredAnswer[] = [], answers: Parameters<typeof open>[1] = {}) {
  const page = await openAnswers(items, answers);
  await page.user.click(category(name));
  return page;
}

/** Opens Answers with these saved. The server's answers can be replaced one by one. */
async function openAnswers(items: StoredAnswer[] = [], answers: Parameters<typeof open>[1] = {}) {
  const page = await open("/answers", {
    "GET /hunter/profile": profile(),
    [CATALOG_US]: CATALOG,
    "GET /hunter/answers": { items },
    ...answers,
  });
  await heading("Answers");
  await screen.findByRole("region", { name: "More questions" });
  return page;
}

const region = (name: string) => screen.getByRole("region", { name });
const item = (key: string) => document.querySelector(`li[data-key="${key}"]`) as HTMLElement;
const row = (key: string) => within(item(key));
const keysIn = (part: HTMLElement) =>
  [...part.querySelectorAll<HTMLElement>("li[data-key]")].map((node) => node.dataset.key);
const category = (name: string) => screen.getByRole("button", { name: new RegExp(`^${name},`) });
const latest = () => within(screen.getByRole("status", { name: "Latest change" }));

describe("order and progress", () => {
  it('asks for the questions of the profile\'s regions, and lists the key ones first with "n of N answered"', async () => {
    const { to } = await openAnswers([yes("work_auth_us")]);
    expect(to(CATALOG_US)).toHaveLength(1);
    const key = region("Key questions");
    expect(keysIn(key)).toEqual(["work_auth_us", "needs_sponsorship_now", "protected_veteran_status"]);
    // A special-category key question declines unless told otherwise, as `/setup` counts it.
    expect(within(key).getByText("2 of 3 answered")).toBeVisible();
    expect(within(key).getByText("The questions nearly every application asks. Answer these first.")).toBeVisible();
    expect(screen.queryByText(/All key questions answered/)).toBeNull();
    expect(keysIn(region("More questions"))).not.toContain("work_auth_us");
  });

  it("says when every key question is answered, announces the save, and Today counts it again", async () => {
    const { user, to } = await open("/", {
      "GET /hunter/profile": profile(),
      [CATALOG_US]: CATALOG,
      "GET /hunter/answers": { items: [yes("work_auth_us")] },
      [PUT("needs_sponsorship_now")]: echo,
    });
    await heading("Nothing needs you right now");
    expect(to("GET /hunter/setup")).toHaveLength(1);
    await user.click(screen.getAllByRole("link", { name: "Answers" })[0] as HTMLElement);
    await heading("Answers");

    await user.click(await within(item("needs_sponsorship_now")).findByRole("radio", { name: "No" }));
    await user.click(row("needs_sponsorship_now").getByRole("button", { name: `Save answer: ${SPONSORSHIP}` }));

    expect(await latest().findByText("Answer saved.")).toBeVisible();
    expect(to(PUT("needs_sponsorship_now"))[0]?.json).toEqual({
      scope: "global",
      answer_mode: "saved",
      value_kind: "select",
      value: "No",
    });
    const key = region("Key questions");
    expect(within(key).getByText("3 of 3 answered")).toBeVisible();
    expect(
      within(key).getByText("All key questions answered. Hunter can fill these in on every application."),
    ).toBeVisible();
    expect(within(key).queryByText(/Answer these first/)).toBeNull();

    await user.click(screen.getAllByRole("link", { name: "Today" })[0] as HTMLElement);
    await heading("Nothing needs you right now");
    await waitFor(() => expect(to("GET /hunter/setup")).toHaveLength(2));
  });

  it("filters the rest by category, with a count on each, opening on the first with a question to answer", async () => {
    const { user } = await openAnswers([
      storedAnswer({ question_key: "desired_employment_type", value: ["Full-time"], value_kind: "multi_select" }),
    ]);
    const filter = within(screen.getByRole("group", { name: "Question categories" }));
    // In the catalog's order of categories. The count is read out in words.
    expect(filter.getAllByRole("button").map((button) => button.textContent)).toEqual([
      "Location and availability1/1, 1 of 1 saved",
      "Experience and skills0/1, 0 of 1 saved",
      "Consents and acknowledgements0/1, 0 of 1 saved",
    ]);
    expect(category("Location and availability")).toHaveAccessibleName("Location and availability, 1 of 1 saved");
    expect(within(category("Location and availability")).getByText("1/1")).toBeVisible();
    expect(category("Experience and skills")).toHaveAttribute("aria-pressed", "true");
    expect(category("Location and availability")).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("heading", { level: 3, name: "Experience and skills" })).toBeVisible();

    await user.click(category("Consents and acknowledgements"));
    expect(category("Consents and acknowledgements")).toHaveAttribute("aria-pressed", "true");
    expect(category("Experience and skills")).toHaveAttribute("aria-pressed", "false");
    expect(screen.getByRole("heading", { level: 3, name: "Consents and acknowledgements" })).toBeVisible();
    expect(screen.queryByRole("heading", { level: 3, name: "Experience and skills" })).toBeNull();
    expect(screen.getByRole("group", { name: ARBITRATION })).toBeVisible();
    expect(screen.queryByRole("textbox", { name: "Skills" })).toBeNull();
    // Nothing of it goes to the address.
    expect(address()).toBe("/hunter/answers");
  });

  it("keeps what was typed in a category while another is open", async () => {
    const { user } = await openOn("Experience and skills");
    await user.type(screen.getByRole("textbox", { name: "Skills" }), "Python");
    await user.click(category("Consents and acknowledgements"));
    await user.click(category("Experience and skills"));
    expect(screen.getByRole("textbox", { name: "Skills" })).toHaveValue("Python");
  });
});

describe("controls send what the server stores", () => {
  it("saves an optionless multi-select, one item a line, as a list", async () => {
    const { user, to } = await openOn("Experience and skills", [], { [PUT("skills_list")]: echo });
    const skills = screen.getByRole("textbox", { name: "Skills" });
    expect(skills.tagName).toBe("TEXTAREA");
    expect(skills).toHaveAccessibleDescription("One per line.");
    await user.type(skills, "Python{Enter}Austin, TX{Enter}{Enter}  Go  ");
    await user.click(screen.getByRole("button", { name: "Save answer: Skills" }));
    await latest().findByText("Answer saved.");

    expect(to(PUT("skills_list"))[0]?.json).toEqual({
      scope: "global",
      answer_mode: "saved",
      value_kind: "multi_select",
      value: ["Python", "Austin, TX", "Go"],
    });
    expect(category("Experience and skills")).toHaveAccessibleName("Experience and skills, 1 of 1 saved");
    expect(screen.getByRole("textbox", { name: "Skills" })).toHaveValue("Python\nAustin, TX\nGo");
  });

  it("shows a stored list one a line", async () => {
    await openOn("Experience and skills", [
      storedAnswer({ question_key: "skills_list", value: ["Python", "Go"], value_kind: "multi_select" }),
    ]);
    expect(screen.getByRole("textbox", { name: "Skills" })).toHaveValue("Python\nGo");
  });

  it("shows a multi-select with options as check boxes, and saves the texts of those ticked", async () => {
    const { user, to } = await openAnswers([], { [PUT("desired_employment_type")]: echo });
    await user.click(category("Location and availability"));
    const group = within(screen.getByRole("group", { name: EMPLOYMENT }));
    expect(group.getAllByRole("checkbox")).toHaveLength(7);
    await user.click(group.getByRole("checkbox", { name: "Contract" }));
    await user.click(group.getByRole("checkbox", { name: "Full-time" }));
    await user.click(screen.getByRole("button", { name: `Save answer: ${EMPLOYMENT}` }));
    await latest().findByText("Answer saved.");

    const sent = to(PUT("desired_employment_type"))[0]?.json as NewAnswer;
    expect(sent.value_kind).toBe("multi_select");
    // In the catalog's order, whichever was ticked first.
    expect(sent.value).toEqual(["Full-time", "Contract"]);
    const ticked = within(screen.getByRole("group", { name: EMPLOYMENT }))
      .getAllByRole("checkbox", { checked: true })
      .map((box) => (box as HTMLInputElement).value);
    expect(ticked).toEqual(["Full-time", "Contract"]);
  });

  it("shows a yes or no with options as radio buttons in the options' words, and saves the option", async () => {
    const { user, to } = await openAnswers([], { [PUT("arbitration_agreement_acknowledgement")]: echo });
    await user.click(category("Consents and acknowledgements"));
    const group = within(screen.getByRole("group", { name: ARBITRATION }));
    expect(group.getAllByRole("radio").map((radio) => radio.getAttribute("value"))).toEqual([
      "I agree",
      "I do not agree",
    ]);
    await user.click(group.getByRole("radio", { name: "I agree" }));
    await user.click(screen.getByRole("button", { name: `Save answer: ${ARBITRATION}` }));
    await latest().findByText("Answer saved.");

    expect((to(PUT("arbitration_agreement_acknowledgement"))[0]?.json as NewAnswer).value).toBe("I agree");
    expect(
      within(screen.getByRole("group", { name: ARBITRATION })).getByRole("radio", { checked: true }),
    ).toHaveAttribute("value", "I agree");
  });

  it('shows a stored "Yes" ticked', async () => {
    await openAnswers([yes("work_auth_us")]);
    expect(within(screen.getByRole("group", { name: WORK_AUTH })).getByRole("radio", { name: "Yes" })).toBeChecked();
  });

  it('turns to "Use this answer" when a value is typed or chosen', async () => {
    const { user } = await openOn("Experience and skills");
    const mode = screen.getByRole("combobox", { name: "How to answer: Skills" }) as HTMLSelectElement;
    expect(mode).toHaveValue("ask");
    expect(mode.selectedOptions[0]?.textContent).toBe("Ask me each time");
    await user.type(screen.getByRole("textbox", { name: "Skills" }), "Python");
    expect(mode).toHaveValue("saved");
    expect(mode.selectedOptions[0]?.textContent).toBe("Use this answer");

    await user.click(row("work_auth_us").getByRole("radio", { name: "No" }));
    expect(screen.getByRole("combobox", { name: `How to answer: ${WORK_AUTH}` })).toHaveValue("saved");
  });

  it("saves another way of answering without a value", async () => {
    const { user, to } = await openAnswers([yes("work_auth_us")], { [PUT("work_auth_us")]: echo });
    await user.selectOptions(
      screen.getByRole("combobox", { name: `How to answer: ${WORK_AUTH}` }),
      "Decline to answer",
    );
    await user.click(screen.getByRole("button", { name: `Save answer: ${WORK_AUTH}` }));
    await latest().findByText("Answer saved.");
    expect(to(PUT("work_auth_us"))[0]?.json).toEqual({
      scope: "global",
      answer_mode: "decline",
      value_kind: "select",
    });
    expect(row("work_auth_us").getByText("Saved · Decline to answer")).toBeVisible();
  });
});

describe("what a save says", () => {
  it("marks the control on a 422, with the error beside it and not in the notice", async () => {
    const { user } = await openOn("Experience and skills", [], {
      [PUT("skills_list")]: status(422, [
        { loc: ["body", "value"], msg: "Input should be a valid list", type: "list_type" },
      ]),
    });
    await user.type(screen.getByRole("textbox", { name: "Skills" }), "Python");
    await user.click(screen.getByRole("button", { name: "Save answer: Skills" }));

    const alert = await row("skills_list").findByRole("alert");
    expect(alert).toHaveTextContent(/valid list/);
    const skills = screen.getByRole("textbox", { name: "Skills" });
    expect(skills).toHaveAttribute("aria-invalid", "true");
    expect(skills).toHaveAccessibleDescription(/valid list/);
    expect(latest().queryByText("Answer saved.")).toBeNull();
    // Typing again takes the mark away.
    await user.type(skills, "!");
    expect(skills).not.toHaveAttribute("aria-invalid");
  });

  it("asks for a value before saving one, and sends nothing", async () => {
    const { user, to } = await openOn("Experience and skills");
    await user.selectOptions(screen.getByRole("combobox", { name: "How to answer: Skills" }), "Use this answer");
    await user.click(screen.getByRole("button", { name: "Save answer: Skills" }));
    expect(row("skills_list").getByRole("alert")).toHaveTextContent(
      "Enter an answer, or choose another way to answer.",
    );
    expect(screen.getByRole("textbox", { name: "Skills" })).toHaveFocus();
    expect(to(PUT("skills_list"))).toHaveLength(0);
  });

  it("says why a save failed, without marking the answer wrong", async () => {
    const { user } = await openOn("Experience and skills", [], { [PUT("skills_list")]: status(500) });
    await user.type(screen.getByRole("textbox", { name: "Skills" }), "Python");
    await user.click(screen.getByRole("button", { name: "Save answer: Skills" }));
    expect(await row("skills_list").findByRole("alert")).toHaveTextContent("Something went wrong. Try again.");
    expect(screen.getByRole("textbox", { name: "Skills" })).not.toHaveAttribute("aria-invalid");
    expect(screen.getByRole("textbox", { name: "Skills" })).toHaveValue("Python");
  });
});

describe("special-category questions", () => {
  const VALUE = "I am not a protected veteran";
  const special = () =>
    storedAnswer({
      question_key: "protected_veteran_status",
      value: VALUE,
      sensitivity: "special",
      value_kind: "select",
    });

  it("shows neither control nor value until Show, and Hide takes both off the page", async () => {
    const { user } = await openAnswers([special()]);
    const sealed = () => item("protected_veteran_status");
    expect(sealed().querySelector("input, select, textarea")).toBeNull();
    expect(sealed()).not.toHaveTextContent(VALUE);
    expect(sealed()).toHaveTextContent("Answered — hidden · Use this answer");
    expect(row("protected_veteran_status").getByText("Special category")).toBeVisible();

    await user.click(screen.getByRole("button", { name: `Show answer: ${VETERAN}` }));
    const group = screen.getByRole("group", { name: VETERAN });
    const checked = within(group).getByRole("radio", { checked: true });
    expect(checked).toHaveAttribute("value", VALUE);
    expect(checked).toHaveFocus();
    expect(group).toHaveAccessibleDescription("Hunter never sends this answer to the AI.");
    expect(group).toHaveTextContent(VALUE);
    expect(sealed().querySelector('input[type="password"]')).toBeNull();

    await user.click(screen.getByRole("button", { name: `Hide answer: ${VETERAN}` }));
    expect(sealed().querySelector("input, select, textarea")).toBeNull();
    expect(sealed()).not.toHaveTextContent(VALUE);
    expect(screen.getByRole("button", { name: `Show answer: ${VETERAN}` })).toHaveFocus();
  });

  it('says "Not answered" with the catalog\'s way of answering when nothing is stored', async () => {
    await openAnswers();
    expect(item("protected_veteran_status")).toHaveTextContent("Not answered · Decline to answer (default)");
  });

  it("is saved, once shown, like any other", async () => {
    const { user, to } = await openAnswers([], { [PUT("protected_veteran_status")]: echo });
    await user.click(screen.getByRole("button", { name: `Show answer: ${VETERAN}` }));
    await user.click(within(screen.getByRole("group", { name: VETERAN })).getByRole("radio", { name: VALUE }));
    await user.click(screen.getByRole("button", { name: `Save answer: ${VETERAN}` }));
    await latest().findByText("Answer saved.");
    expect(to(PUT("protected_veteran_status"))[0]?.json).toEqual({
      scope: "global",
      answer_mode: "saved",
      value_kind: "select",
      value: VALUE,
    });
  });
});

describe("names and words", () => {
  it("names each control by its question: a label for one control, a legend for a group", async () => {
    await openOn("Experience and skills");
    expect(screen.getByRole("textbox", { name: "Skills" })).toBeVisible();
    expect(screen.getByRole("group", { name: WORK_AUTH }).tagName).toBe("FIELDSET");
    expect(screen.getByRole("combobox", { name: `How to answer: ${WORK_AUTH}` })).toBeVisible();
    for (const node of document.querySelectorAll("label[for]")) {
      const target = document.getElementById((node as HTMLLabelElement).htmlFor);
      expect(target, `"${node.textContent}" names a control`).not.toBeNull();
      expect(target?.tagName).not.toBe("FIELDSET");
    }
  });

  it("never shows the catalog's notes or a raw code", async () => {
    const { user } = await openAnswers([
      yes("work_auth_us"),
      storedAnswer({ question_key: "needs_sponsorship_now", answer_mode: "ask", source: "catalog_default" }),
    ]);
    for (const name of ["Experience and skills", "Location and availability", "Consents and acknowledgements"]) {
      await user.click(category(name));
      const text = document.querySelector("main")?.textContent ?? document.body.textContent ?? "";
      for (const note of Object.values(NOTES)) expect(text).not.toContain(note);
      expect(text).not.toMatch(/\b[a-z]+(?:_[a-z0-9]+)+\b/);
    }
    const text = document.querySelector("main")?.textContent ?? "";
    expect(text).toMatch(/Ask me each time/);
    expect(row("needs_sponsorship_now").getByText("Catalog default")).toBeVisible();
    expect(text).not.toMatch(/\bsaved\b/);
  });

  it("says when the profile's regions have no questions", async () => {
    await open("/answers", {
      "GET /hunter/profile": profile(),
      [CATALOG_US]: { ...CATALOG, count: 0, questions: [] },
      "GET /hunter/answers": { items: [] },
    });
    expect(await screen.findByText("No questions for these regions.")).toBeVisible();
  });

  it("asks for the questions of no region in particular when the profile could not be loaded", async () => {
    const { to } = await open("/answers", {
      "GET /hunter/profile": status(500),
      "GET /hunter/catalog?regions=": CATALOG,
      "GET /hunter/answers": { items: [] },
    });
    expect(await screen.findByRole("group", { name: WORK_AUTH })).toBeVisible();
    expect(to("GET /hunter/catalog?regions=")).toHaveLength(1);
  });

  it("offers to try again when the questions could not be loaded", async () => {
    const { user, routes, to } = await open("/answers", {
      "GET /hunter/profile": profile(),
      [CATALOG_US]: status(500),
      "GET /hunter/answers": { items: [] },
    });
    expect(await screen.findByText("The questions could not be loaded.")).toBeVisible();
    routes[CATALOG_US] = CATALOG;
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("group", { name: WORK_AUTH })).toBeVisible();
    expect(to(CATALOG_US)).toHaveLength(2);
  });

  it("says when the saved answers could not be loaded, and shows no question to save over them", async () => {
    const { user, routes, to } = await open("/answers", {
      "GET /hunter/profile": profile(),
      [CATALOG_US]: CATALOG,
      "GET /hunter/answers": status(500),
    });
    expect(await screen.findByText("Your saved answers could not be loaded.")).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent("Something went wrong. Try again.");
    expect(screen.queryByRole("group", { name: WORK_AUTH })).toBeNull();
    expect(screen.queryByRole("button", { name: /^Save answer/ })).toBeNull();
    expect(screen.queryByText(/Not answered/)).toBeNull();

    routes["GET /hunter/answers"] = { items: [yes("work_auth_us")] };
    await user.click(screen.getByRole("button", { name: "Try again" }));
    const group = await screen.findByRole("group", { name: WORK_AUTH });
    expect(within(group).getByRole("radio", { name: "Yes" })).toBeChecked();
    expect(to("GET /hunter/answers")).toHaveLength(2);
    // The questions had come: only what failed is asked again.
    expect(to(CATALOG_US)).toHaveLength(1);
  });
});

describe("Save on each question (R24)", () => {
  it("is quiet and off until the question differs from what is saved, and off again after the save", async () => {
    const { user, to } = await openAnswers([yes("work_auth_us")], { [PUT("work_auth_us")]: echo });
    const save = () => screen.getByRole("button", { name: `Save answer: ${WORK_AUTH}` });
    expect(save()).not.toHaveClass("bg-brand");
    expect(save()).toBeDisabled();
    await user.click(row("work_auth_us").getByRole("radio", { name: "No" }));
    expect(save()).toBeEnabled();
    await user.click(row("work_auth_us").getByRole("radio", { name: "Yes" }));
    expect(save()).toBeDisabled();
    await user.click(row("work_auth_us").getByRole("radio", { name: "No" }));
    await user.click(save());
    await latest().findByText("Answer saved.");

    expect(to(PUT("work_auth_us"))).toHaveLength(1);
    expect(save()).toBeDisabled();
    // The answer has the focus, not the page.
    expect(row("work_auth_us").getByRole("radio", { name: "No" })).toHaveFocus();
  });
});

describe("nothing of an answer is kept (R8)", () => {
  it("writes no answer to web storage or the address", async () => {
    const { user } = await openOn("Experience and skills", [], { [PUT("skills_list")]: echo });
    await user.type(screen.getByRole("textbox", { name: "Skills" }), "Cobol");
    await user.click(screen.getByRole("button", { name: `Show answer: ${VETERAN}` }));
    await user.click(screen.getByRole("radio", { name: "I am not a protected veteran" }));
    await user.click(screen.getByRole("button", { name: "Save answer: Skills" }));
    await latest().findByText("Answer saved.");
    await settle();

    const stored = [localStorage, sessionStorage].flatMap((storage) =>
      Object.keys(storage).map((name) => `${name}=${storage.getItem(name)}`),
    );
    expect(stored.join("\n")).not.toMatch(/Cobol|protected veteran/);
    expect(address()).toBe("/hunter/answers");
  });
});
