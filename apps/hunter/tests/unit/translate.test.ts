import { describe, expect, it } from "vitest";
import { chars, linkedinIssues, translationIssues } from "@/domain/translate";

const CHECK_OK = {
  passed: true,
  numbers: { missing: [], extra: [] },
  entities: { missing: [] },
  length_ratio: 1.1,
  untranslated: [],
};

/** Ported from the old module's cases (`frontend/tests/hunter-translate.test.js`). */
describe("a translation's check in words", () => {
  it("words every issue of a failed check", () => {
    const issues = translationIssues(
      {
        passed: false,
        numbers: { missing: ["40,000"], extra: ["12"] },
        entities: { missing: ["Acme Corp"] },
        length_ratio: 0.3,
        untranslated: ["Skills", "Projects"],
      },
      "de",
    );
    expect(issues).toEqual([
      "Number 40,000 is missing from the translation",
      "Number 12 was added in the translation",
      "‘Acme Corp’ was changed",
      "2 sections were not translated",
      "The translation is much shorter than the original",
    ]);
    expect(translationIssues(CHECK_OK, "de")).toEqual([]);
    expect(translationIssues({ ...CHECK_OK, passed: false, length_ratio: 0.3 }, "ja")).toEqual([
      "The translation is much shorter than the original",
    ]);
  });

  it("puts a failure that nothing else explains down to a difference", () => {
    expect(translationIssues({ ...CHECK_OK, passed: false, length_ratio: 1 }, "de")).toEqual([
      "The check found a difference from the original",
    ]);
    expect(translationIssues({ ...CHECK_OK, passed: false, length_ratio: 3 }, "fr")).toEqual([
      "The translation is much longer than the original",
    ]);
    // A dense script that is short for another reason is not also too short.
    expect(
      translationIssues({ ...CHECK_OK, passed: false, untranslated: ["Skills"], length_ratio: 0.3 }, "zh"),
    ).toEqual(["1 section was not translated"]);
    expect(translationIssues(null)).toEqual([]);
  });
});

describe("a LinkedIn text's check in words", () => {
  it("words the LinkedIn check", () => {
    expect(
      linkedinIssues(
        {
          passed: false,
          numbers: { invented: ["15"] },
          entities: { invented: ["Google"] },
          length: { limit: 2600, original: 2900, truncated: true },
          consistency: null,
        },
        "About section",
      ),
    ).toEqual([
      "Number 15 is not in your resume",
      "‘Google’ is not in your resume",
      "The About section was too long and was cut to 2,600 characters",
    ]);
  });

  it("adds what the translation of it found, and says something for a bare failure", () => {
    expect(
      linkedinIssues(
        { passed: false, consistency: { passed: false, numbers: { missing: ["5"] }, length_ratio: 1 } },
        "headline",
        "fr",
      ),
    ).toEqual(["Number 5 is missing from the translation"]);
    expect(linkedinIssues({ passed: false }, "headline")).toEqual(["The headline differs from your resume"]);
    expect(linkedinIssues(undefined, "headline")).toEqual([]);
  });

  it("counts an emoji as one character, as LinkedIn does", () => {
    expect(chars("Ingénieur données")).toBe(17);
    expect(chars("Data 🚀")).toBe(6);
    expect(chars(null)).toBe(0);
  });
});
