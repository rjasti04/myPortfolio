import { describe, expect, it } from "vitest";
import { leaderOf, pText, rateWithInterval, variantName, verdictText } from "@/domain/experiments";
import { experiment, resumeFile, variant } from "../stand-in";

/** Ported from the old module's cases (`frontend/tests/hunter-experiments.test.js`), and what it leaves to chance. */
describe("experiments in words", () => {
  it("words a rate with its interval, and each verdict", () => {
    expect(rateWithInterval(variant())).toBe("12% (5-24%)");
    expect(rateWithInterval(variant({ submitted: 0 }))).toBe("—");
    const shown = experiment({
      variants: [variant({ document_id: "d1", label: "Platform" })],
    });
    expect(verdictText(shown)).toBe("Still collecting: each resume needs 20 sent.");
    expect(verdictText({ ...shown, verdict: "leader", leader_document_id: "d1", p_value: 0.0213 })).toBe(
      "Platform is ahead (p = 0.021).",
    );
    expect(verdictText({ ...shown, verdict: "leader", leader_document_id: "d1", p_value: 0.02 })).toBe(
      "Platform is ahead (p = 0.02).",
    );
    expect(verdictText({ ...shown, verdict: "no_clear_winner" })).toBe("No clear winner yet.");
  });

  it("gives a rate without its range where the server sent none", () => {
    expect(rateWithInterval(variant({ ci_low: null }))).toBe("12%");
    expect(rateWithInterval(variant({ response_rate: null }))).toBe("—");
    expect(rateWithInterval(null)).toBe("—");
  });

  it("writes a p-value as a reader expects it, and none where there is none", () => {
    expect(pText(0.0004)).toBe("p < 0.001");
    expect(pText(0.04567)).toBe("p = 0.046");
    // Not "p < 0.001": a leader without a p-value says nothing of one.
    expect(pText(null)).toBe("");
    expect(pText("not a number")).toBe("");
    expect(verdictText(experiment({ verdict: "leader", leader_document_id: "resume-1" }))).toBe(
      "Data roles 2026 is ahead.",
    );
  });

  it("names a resume by the variant, then by the resume, and never by its id", () => {
    const masters = [resumeFile({ id: "d9", label: null, filename: "ml.pdf" })];
    const shown = experiment({ variants: [variant({ document_id: "d9", label: "" })] });
    expect(variantName(shown, "d9", masters)).toBe("ml.pdf");
    expect(variantName(shown, "gone", masters)).toBe("This resume");
    expect(leaderOf(experiment(), masters)).toBeNull();
    expect(leaderOf(experiment({ verdict: "leader", leader_document_id: "resume-1" }), masters)).toBe(
      "Data roles 2026",
    );
  });
});
