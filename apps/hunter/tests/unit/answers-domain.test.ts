import { describe, expect, it } from "vitest";
import {
  answerBody,
  categories,
  categoryLabel,
  choicesOf,
  globalAnswers,
  keyProgress,
  matchOption,
  modeText,
  openCategory,
  questionControl,
  questionText,
  sealedText,
  sentValue,
  shownValue,
  startMode,
} from "@/domain/answers";
import { question, storedAnswer } from "../stand-in";

/** Ported from the old page's cases (`frontend/tests/hunter-answers.test.js`): what each control is, shows and sends. */
const asked = (answer_type: string, options: string[] | null = null) => ({ answer_type, options });
const EMPLOYMENT = ["Full-time", "Part-time", "Contract", "Contract-to-hire", "Temporary", "Internship", "Seasonal"];

describe("a question's control", () => {
  it.each([
    [asked("multi_select", EMPLOYMENT), "checkboxes", "multi_select"],
    [asked("multi_select"), "lines", "multi_select"],
    [asked("boolean", ["Yes", "No"]), "radios", "select"],
    [asked("boolean", ["I agree", "I do not agree"]), "radios", "select"],
    [asked("single_select", ["A", "B", "C"]), "radios", "select"],
    [asked("single_select", EMPLOYMENT), "select", "select"],
    [asked("consent_checkbox"), "yesno", "boolean"],
    [asked("text_list"), "lines", "multi_select"],
    [asked("long_text"), "textarea", "text"],
    [asked("integer"), "number", "number"],
    [asked("NUMBER"), "number", "number"],
    [asked("date"), "date", "date"],
    [asked("url"), "url", "text"],
    [asked("something_new"), "text", "text"],
    [asked("single_select", []), "text", "text"],
  ])("%o is %s, sent as %s", (shape, control, kind) => {
    expect(questionControl(shape)).toEqual({ control, kind });
  });

  it("offers Yes and No for a yes or no without options, and the options' text otherwise", () => {
    expect(choicesOf(asked("boolean"))).toEqual([
      ["true", "Yes"],
      ["false", "No"],
    ]);
    expect(choicesOf(asked("boolean", ["Yes", "No"]))).toEqual([
      ["Yes", "Yes"],
      ["No", "No"],
    ]);
  });
});

describe("what a control shows and sends", () => {
  it("saves an optionless list one item a line, commas and all, and shows a stored one a line", () => {
    const skills = asked("multi_select");
    expect(sentValue(skills, ["SQL\n\n  Austin, TX \nPython"])).toEqual(["SQL", "Austin, TX", "Python"]);
    expect(sentValue(skills, ["  \n"])).toBeNull();
    expect(shownValue(skills, ["SQL", "Python"])).toEqual(["SQL\nPython"]);
  });

  it("ticks the stored options of a multi-select, in the options' order, and sends their text", () => {
    const kind = asked("multi_select", EMPLOYMENT);
    expect(shownValue(kind, ["contract", "full-time", "nothing like it"])).toEqual(["Full-time", "Contract"]);
    expect(shownValue(kind, "Part-time")).toEqual(["Part-time"]);
    expect(sentValue(kind, ["Full-time", "Contract"])).toEqual(["Full-time", "Contract"]);
    expect(sentValue(kind, [])).toBeNull();
  });

  it('shows a stored "Yes", or true, as the option, and sends the option\'s text', () => {
    const work = asked("boolean", ["Yes", "No"]);
    expect(shownValue(work, "Yes")).toEqual(["Yes"]);
    expect(shownValue(work, true)).toEqual(["Yes"]);
    expect(shownValue(work, "false")).toEqual(["No"]);
    expect(shownValue(work, null)).toEqual([]);
    expect(sentValue(work, ["Yes"])).toBe("Yes");
    expect(sentValue(work, [])).toBeNull();
  });

  it("folds a stored value to the option as the server does", () => {
    expect(matchOption("i agree", ["I agree", "I do not agree"])).toBe("I agree");
    expect(matchOption(" contract ", EMPLOYMENT)).toBe("Contract");
    expect(matchOption("intern", EMPLOYMENT)).toBe("Internship");
    expect(matchOption("nothing", EMPLOYMENT)).toBeNull();
    expect(matchOption(undefined, EMPLOYMENT)).toBeNull();
  });

  it("sends a yes or no without options as true or false", () => {
    const consent = asked("consent_checkbox");
    expect(shownValue(consent, "yes")).toEqual(["true"]);
    expect(shownValue(consent, false)).toEqual(["false"]);
    expect(shownValue(consent, "maybe")).toEqual([]);
    expect(sentValue(consent, ["true"])).toBe(true);
    expect(sentValue(consent, ["false"])).toBe(false);
  });

  it("sends a number as a number, and text trimmed", () => {
    expect(sentValue(asked("integer"), ["12"])).toBe(12);
    expect(sentValue(asked("integer"), [""])).toBeNull();
    expect(sentValue(asked("text"), ["  Northwind  "])).toBe("Northwind");
    expect(sentValue(asked("text"), ["   "])).toBeNull();
    expect(shownValue(asked("text"), { a: 1 })).toEqual(['{"a":1}']);
  });

  it("sends a value only with a saved answer, and none at all is refused before it leaves", () => {
    const work = asked("boolean", ["Yes", "No"]);
    expect(answerBody(work, "saved", ["No"])).toEqual({
      scope: "global",
      answer_mode: "saved",
      value_kind: "select",
      value: "No",
    });
    expect(answerBody(work, "ask", ["No"])).toEqual({ scope: "global", answer_mode: "ask", value_kind: "select" });
    expect(answerBody(work, "saved", [])).toBeNull();
  });
});

describe("the questions in words", () => {
  const work = question({ key: "work_auth_us", core: true, typical_phrasings: ["Are you authorized to work?"] });
  const sponsor = question({ key: "needs_sponsorship_now", core: true });
  const veteran = question({
    key: "protected_veteran_status",
    core: true,
    sensitivity: "special_category",
    default_mode: "decline",
    category: "eeo_self_id",
  });
  const skills = question({ key: "skills_list", category: "experience_skills" });
  const kind = question({ key: "desired_employment_type", category: "logistics_availability" });
  const arbitration = question({ key: "arbitration", category: "consent_attestation" });
  const custom = question({ key: "custom_one", category: "a_new_category" });
  const all = [skills, work, sponsor, veteran, kind, arbitration, custom];

  it("names a question by its first phrasing, or its key in words", () => {
    expect(questionText(work)).toBe("Are you authorized to work?");
    expect(questionText(sponsor)).toBe("Needs sponsorship now");
    expect(categoryLabel("eeo_self_id")).toBe("Voluntary self-identification");
    expect(categoryLabel("a_new_category")).toBe("A new category");
  });

  it("says how a sealed question is answered without its value", () => {
    expect(sealedText(veteran, undefined)).toBe("Not answered · Decline to answer (default)");
    const saved = storedAnswer({ question_key: veteran.key, value: "I am not a protected veteran" });
    expect(sealedText(veteran, saved)).toBe("Answered — hidden · Use this answer");
    expect(sealedText(veteran, saved)).not.toContain("veteran");
    expect(modeText(work, undefined)).toBe("Ask me each time (default)");
    expect(startMode(work, undefined)).toBe("ask");
    expect(startMode(work, storedAnswer({ question_key: work.key, answer_mode: "decline" }))).toBe("decline");
  });

  it("counts the key questions, a special one as answered by declining", () => {
    const none = globalAnswers([]);
    expect(keyProgress(all, none)).toMatchObject({ text: "1 of 3 answered", isDone: false });
    const answers = globalAnswers([
      storedAnswer({ question_key: work.key, value: "Yes" }),
      storedAnswer({ question_key: sponsor.key, value: "No" }),
      // For one employer only: not an answer for every application.
      storedAnswer({ question_key: kind.key, scope: "company:contoso", value: ["Contract"] }),
    ]);
    expect(keyProgress(all, answers)).toMatchObject({ text: "3 of 3 answered", isDone: true });
    expect(answers.has(kind.key)).toBe(false);
  });

  it("groups the rest by category in the catalog's order, with what is saved of each", () => {
    const answers = globalAnswers([storedAnswer({ question_key: skills.key, value: ["SQL"] })]);
    const list = categories(all, answers);
    expect(list.map(({ code, count }) => [code, count])).toEqual([
      ["logistics_availability", "0/1"],
      ["experience_skills", "1/1"],
      ["consent_attestation", "0/1"],
      ["a_new_category", "0/1"],
    ]);
    expect(list.flatMap(({ questions }) => questions)).not.toContain(work);
  });

  it("opens the category chosen before, else the first with a question to answer", () => {
    const answers = globalAnswers([
      storedAnswer({ question_key: kind.key, value: ["Contract"] }),
      storedAnswer({ question_key: skills.key, value: ["SQL"] }),
    ]);
    const list = categories(all, answers);
    expect(openCategory(list, answers)).toBe("consent_attestation");
    expect(openCategory(list, answers, "experience_skills")).toBe("experience_skills");
    expect(openCategory(list, answers, "gone")).toBe("consent_attestation");
    expect(openCategory([], answers)).toBeNull();
  });
});
