import { describe, expect, it } from "vitest";
import { actionPage, evidenceText, rangeProblem, rateText, splitsOf } from "@/domain/insights";
import { deleteQuestionBody, grouped, jobOf, sizeText } from "@/domain/resumes";
import { copyFile, metrics, resumeFile } from "../stand-in";

describe("insights in words", () => {
  // Ported from the old module's case (`frontend/tests/hunter-insights.test.js`).
  it("words evidence as one sentence of counts", () => {
    expect(evidenceText({ submitted: 8, responded: 0 })).toBe("Based on 8 sent and 0 answered.");
    expect(evidenceText({ discovered: 1200, ghost_suspected: 700, odd_key: 2 })).toBe(
      "Based on 1,200 listings found, 700 looked stale and 2 odd key.",
    );
    expect(evidenceText({})).toBe("");
  });

  it('writes "—" for a rate with nothing sent, never 0.0% or NaN', () => {
    expect(rateText(0, 0)).toBe("—");
    expect(rateText(null, 4)).toBe("—");
    expect(rateText(0.25, 4)).toBe("25.0%");
    expect(rateText(0, 1)).toBe("0.0%");
  });

  it("leaves out a split of one part, and names every part in words", () => {
    const splits = splitsOf(metrics());
    expect(splits.map(({ title }) => title)).toEqual(["By rewrite level", "By source", "By base resume"]);
    expect(splits.map(({ rows }) => rows.map(({ name }) => name))).toEqual([
      ["L1 · Reorder and select bullets", "L3 · Reword and infer (you confirm each new claim)"],
      ["A link you added", "Not recorded"],
      ["Platform resume", "Deleted resume"],
    ]);
    // A resume's id is never a name.
    const gone = metrics({
      by_master_variant: [
        { key: "unknown", submitted: 1, responded: 0, response_rate: 0, label: null },
        { key: "7d9f0c1e-0000-4000-8000-000000000003", submitted: 1, responded: 1, response_rate: 1, label: null },
      ],
    });
    expect(
      splitsOf(gone)
        .at(-1)
        ?.rows.map(({ name }) => name),
    ).toEqual(["Not recorded", "Deleted resume"]);
  });

  it("sends each suggestion to the page where it is carried out", () => {
    expect(actionPage("edit_search")).toEqual({ to: "/searches", name: "Searches" });
    expect(actionPage("set_rewrite_level")).toEqual({ to: "/profile", name: "Profile" });
    expect(actionPage("adopt_winner")).toBeNull();
    expect(actionPage("constructor")).toBeNull();
  });

  it("takes a range whose first day is no later than its last, up to today", () => {
    expect(rangeProblem("2026-12-01", "2026-12-01", "2026-12-23")).toBeNull();
    expect(rangeProblem("2026-12-02", "2026-12-01", "2026-12-23")).toMatch(/no later than the last/);
    expect(rangeProblem("2026-12-01", "2026-12-24", "2026-12-23")).toMatch(/not in the future/);
    expect(rangeProblem("2025-01-01", "2026-12-23", "2026-12-23")).toMatch(/a year at most/);
    expect(rangeProblem("", "2026-12-01", "2026-12-23")).toMatch(/first and a last day/);
  });
});

describe("resumes in words", () => {
  it("writes a size as the old page did", () => {
    expect([sizeText(800), sizeText(48_213), sizeText(2_400_000)]).toEqual(["800 B", "47 KB", "2.3 MB"]);
  });

  it("puts each copy under its resume, and the others apart", () => {
    const orphan = copyFile({ id: "copy-2", parent_id: "gone" });
    const { bases, others } = grouped([resumeFile(), copyFile(), orphan]);
    expect(bases.map(({ base, copies }) => [base.id, copies.map(({ id }) => id)])).toEqual([["resume-1", ["copy-1"]]]);
    expect(others.map(({ id }) => id)).toEqual(["copy-2"]);
  });

  it("names the drafts that go with a resume, by their jobs", () => {
    const other = copyFile({ application: { id: "job-5", title: null, company: "Contoso", status: "queued" } });
    expect(deleteQuestionBody([copyFile()])).toBe(
      "1 draft tailored copy is deleted with it: Staff Data Engineer · Tailspin Energy. Its job goes back to the queue, to be tailored again.",
    );
    expect(deleteQuestionBody([copyFile(), other])).toMatch(
      /^2 draft tailored copies are deleted with it: .+; Contoso\. Their jobs go/,
    );
    expect(deleteQuestionBody([])).toBe("It has no draft tailored copies, so only this file is deleted.");
    expect(jobOf(copyFile({ application: null, kind: "cover_letter" }))).toBe("Cover letter");
    expect(jobOf(copyFile({ application: null }))).toBe("Job removed");
  });
});
