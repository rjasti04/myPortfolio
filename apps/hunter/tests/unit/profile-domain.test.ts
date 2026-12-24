import { describe, expect, it } from "vitest";
import {
  countryChoices,
  endClock,
  fromClock,
  fromEndClock,
  isActiveDay,
  linksText,
  matchesPlace,
  MAX_REGIONS,
  MAX_SKILLS,
  NUMBER_RULES,
  parseLinks,
  phoneValue,
  problemOf,
  REGION_CODES,
  regionChoices,
  SKILL_RULES,
  skillNameProblem,
  skillRow,
  skillsCap,
  skillsPayload,
  timeZones,
  toClock,
  withDay,
} from "@/domain/profile";

/** Ported from the old page's cases (`frontend/tests/hunter-profile.test.js`), and `constraintMessage` in `hunter-api.js`. */
describe("a field's limits, checked while it is typed", () => {
  it("says a number out of range, and a number that is not whole", () => {
    expect(problemOf("3", NUMBER_RULES.ghost_after_days)).toBe("Must be at least 7.");
    expect(problemOf("181", NUMBER_RULES.ghost_after_days)).toBe("Must be at most 180.");
    expect(problemOf("21", NUMBER_RULES.ghost_after_days)).toBe("");
    expect(problemOf("7.5", NUMBER_RULES.ghost_after_days)).toBe("Use a whole number.");
    expect(problemOf("ten", NUMBER_RULES.pace_max_per_day)).toBe("Enter a number.");
  });

  it("takes 0 jobs a day from email alerts, which turns alert capture off", () => {
    expect(problemOf("0", NUMBER_RULES.jobs_per_day_alerts)).toBe("");
    expect(problemOf("0", NUMBER_RULES.jobs_per_day_searches)).toBe("Must be at least 1.");
  });

  it("leaves an empty field alone unless it is needed", () => {
    expect(problemOf("", NUMBER_RULES.ghost_after_days)).toBe("");
    expect(problemOf("  ", { isRequired: true })).toBe("This field is required.");
  });

  it("checks lengths, addresses and patterns", () => {
    expect(problemOf("x".repeat(81), SKILL_RULES.name)).toBe("Use at most 80 characters.");
    expect(problemOf("ab", { minLength: 3 })).toBe("Use at least 3 characters.");
    expect(problemOf("sam@", { type: "email" })).toBe("Enter a full email address.");
    expect(problemOf("sam@example.com", { type: "email" })).toBe("");
    expect(problemOf("example.com", { type: "url" })).toBe("Enter a full web address, including its scheme.");
    expect(problemOf("12a", { pattern: "\\d{3}" })).toBe("Check the format of this field.");
    expect(problemOf("12a", { pattern: "\\d{3}", patternText: "Three digits." })).toBe("Three digits.");
    expect(problemOf("anything", { pattern: "(" })).toBe("");
  });

  it("takes half years of a skill, and nothing finer", () => {
    expect(problemOf("2.5", SKILL_RULES.years)).toBe("");
    expect(problemOf("2.25", SKILL_RULES.years)).toBe("Use steps of 0.5.");
    expect(problemOf("61", SKILL_RULES.years)).toBe("Must be at most 60.");
  });
});

describe("the skills", () => {
  it("sends [{name, years?, level?}] and leaves the rows with no name out", () => {
    const rows = [
      skillRow({ name: "SQL", years: 6, level: "expert" }),
      skillRow(),
      { name: "  Python ", years: "", level: "" },
      { name: "Go", years: "1.5", level: "familiar" },
    ];
    expect(skillsPayload(rows)).toEqual([
      { name: "SQL", years: 6, level: "expert" },
      { name: "Python" },
      { name: "Go", years: 1.5, level: "familiar" },
    ]);
    expect(skillRow({ name: "Rust", years: null })).toEqual({ name: "Rust", years: "", level: "" });
  });

  it("needs a name once a row holds years or a level, and not on a blank row", () => {
    expect(skillNameProblem({ name: "", years: "3", level: "" })).toBe("This field is required.");
    expect(skillNameProblem({ name: "", years: "", level: "expert" })).toBe("This field is required.");
    expect(skillNameProblem({ name: "", years: "", level: "" })).toBe("");
  });

  it("stops at 200, and says so", () => {
    expect(MAX_SKILLS).toBe(200);
    expect(skillsCap(199)).toBe("Up to 200 skills. Rows with no name are not saved.");
    expect(skillsCap(200)).toBe("You have listed the most skills Hunter keeps (200). Remove one to add another.");
  });
});

describe("where you apply", () => {
  it("lists the region groups first, then the countries by name, and keeps a code it does not know", () => {
    const { chosen, groups, countries } = regionChoices(["us", "XK"]);
    expect(chosen).toEqual(["US", "XK"]);
    expect(groups).toEqual([
      ["REMOTE", "Remote roles"],
      ["EU", "European Union"],
      ["EEA", "European Economic Area"],
      ["LATAM", "Latin America"],
    ]);
    const names = countries.map(([, name]) => name);
    expect(names).toEqual([...names].sort((a, b) => a.localeCompare(b)));
    expect(countries.map(([code]) => code)).toContain("XK");
    expect(countries).toHaveLength(REGION_CODES.length - 4 + 1);
    expect(countries.find(([code]) => code === "US")?.[1]).toBe("United States");
  });

  it("finds a place by its name or its code", () => {
    expect(matchesPlace(["DE", "Germany"], "germ")).toBe(true);
    expect(matchesPlace(["DE", "Germany"], "de")).toBe(true);
    expect(matchesPlace(["DE", "Germany"], "france")).toBe(false);
    expect(matchesPlace(["DE", "Germany"], " ")).toBe(true);
    expect(MAX_REGIONS).toBe(20);
  });

  it("offers every country, with Not set first and the profile's own among them", () => {
    const list = countryChoices("zz");
    expect(list[0]).toEqual(["", "Not set"]);
    expect(list.map(([code]) => code)).toContain("ZZ");
    expect(countryChoices("US").filter(([code]) => code === "US")).toHaveLength(1);
  });
});

describe("links, phone and pace", () => {
  it('reads "a name then the address" a line, and names one without a name by its host', () => {
    expect(
      parseLinks("GitHub https://github.com/you\n\nhttps://www.example.com/me\nMy own site https://me.dev"),
    ).toEqual([
      { label: "GitHub", url: "https://github.com/you" },
      { label: "example.com", url: "https://www.example.com/me" },
      { label: "My own site", url: "https://me.dev" },
    ]);
    expect(parseLinks("not-an-address")).toEqual([{ label: "Link", url: "not-an-address" }]);
    expect(parseLinks(`${"x".repeat(50)} https://a.dev`)[0]?.label).toHaveLength(40);
    expect(linksText([{ label: "GitHub", url: "https://github.com/you" }])).toBe("GitHub https://github.com/you");
  });

  it("sends a phone without its spaces, brackets and dashes", () => {
    expect(phoneValue(" +1 (617) 555-0100 ")).toBe("+16175550100");
  });

  it("writes minutes as a clock, and the end of the day as 23:59, which is 1440", () => {
    expect(toClock(540)).toBe("09:00");
    expect(toClock(-5)).toBe("00:00");
    expect(fromClock("17:30", 0)).toBe(1050);
    expect(fromClock("", 600)).toBe(600);
    expect(endClock(1440)).toBe("23:59");
    expect(fromEndClock("23:59", 0)).toBe(1440);
    expect(fromEndClock("17:00", 0)).toBe(1020);
  });

  it("keeps the active days as bits, Monday first", () => {
    expect([0, 1, 2, 3, 4, 5, 6].map((day) => isActiveDay(31, day))).toEqual([
      true,
      true,
      true,
      true,
      true,
      false,
      false,
    ]);
    expect(withDay(31, 6, true)).toBe(95);
    expect(withDay(31, 0, false)).toBe(30);
  });

  it("offers the browser's time zones with the profile's own among them", () => {
    const zones = timeZones("Mars/Olympus");
    if (zones) {
      expect(zones[0]).toBe("Mars/Olympus");
      expect(zones).toContain("UTC");
    }
  });
});
