import { describe, expect, it } from "vitest";
import type { Application } from "@/api/types";
import {
  type Filters,
  filterJobs,
  fitBand,
  isFiltering,
  moreOptions,
  NO_FILTERS,
  resultLine,
  statusOptions,
} from "@/domain/filters";
import { NEXT_STEPS } from "@/domain/jobs";
import { daysAgo, job, NOW } from "../stand-in";

const keep = (jobs: Application[], filters: Partial<Filters>) =>
  filterJobs(jobs, { ...NO_FILTERS, ...filters }, NOW).map(({ id }) => id);

/** The rules of the old page, with its own cases, ported from `frontend/tests/hunter-filters.test.js`. */
describe("filtering", () => {
  it("keeps every job, in order, when nothing is set", () => {
    expect(keep([job({ id: "a" }), job({ id: "b" })], {})).toEqual(["a", "b"]);
    expect(isFiltering(NO_FILTERS)).toBe(false);
    expect(isFiltering({ ...NO_FILTERS, q: "   " })).toBe(false);
  });

  it("searches the title, the company and the link's host, never its path", () => {
    const none = { title: null, company: null };
    const jobs = [
      job({ id: "title", title: "Staff Data Engineer", company: "Acme", apply_url: null }),
      job({ id: "company", title: "Analyst", company: "Globex", apply_url: null }),
      job({ id: "host", ...none, apply_url: "https://boards.greenhouse.io/initech/jobs/1" }),
      job({ id: "other", title: "Designer", company: "Umbrella", apply_url: "https://lever.co/umbrella/jobs/2" }),
    ];
    expect(keep(jobs, { q: "  ENGINEER " })).toEqual(["title"]);
    expect(keep(jobs, { q: "globex" })).toEqual(["company"]);
    expect(keep(jobs, { q: "greenhouse.io" })).toEqual(["host"]);
    expect(keep(jobs, { q: "jobs" })).toEqual([]);
  });

  it("keeps one status, a group of them, or a column of the board", () => {
    const jobs = ["queued", "submitted", "interviewing", "rejected"].map((status) => job({ id: status, status }));
    expect(keep(jobs, { status: "submitted" })).toEqual(["submitted"]);
    expect(keep(jobs, { status: "group:employer" })).toEqual(["submitted", "interviewing"]);
    expect(keep(jobs, { status: "group:closed" })).toEqual(["rejected"]);
    expect(keep(jobs, { status: "group:progress" })).toEqual(["queued"]);
    expect(keep(jobs, { status: "stage:responded" })).toEqual(["interviewing"]);
  });

  it("knows the five statuses that wait for the user, and what went quiet", () => {
    const jobs = [...NEXT_STEPS, "tailoring", "submitted", "scheduled"].map((status) => job({ id: status, status }));
    expect(keep(jobs, { attention: true })).toEqual(NEXT_STEPS);
    expect(NEXT_STEPS).toHaveLength(5);
    expect(keep([job({ id: "quiet", ghosted: true }), job({ id: "heard" })], { ghosted: true })).toEqual(["quiet"]);
  });

  it("bands the fit score by the number that is shown", () => {
    const jobs = [85, 70, 69, 40, 39, 0, null].map((fit_score) => job({ id: String(fit_score), fit_score }));
    expect(keep(jobs, { fit: "strong" })).toEqual(["85", "70"]);
    expect(keep(jobs, { fit: "fair" })).toEqual(["85", "70", "69", "40"]);
    expect(keep(jobs, { fit: "weak" })).toEqual(["39", "0"]);
    expect(keep(jobs, { fit: "unscored" })).toEqual(["null"]);
    expect(fitBand(69.5)).toBe("strong");
    expect(fitBand("")).toBeNull();
  });

  it("matches a job site on the target or the employer's", () => {
    const jobs = [
      job({ id: "gh", target: "greenhouse" }),
      job({ id: "li", target: "linkedin", employer_target: "greenhouse" }),
      job({ id: "lv", target: "lever" }),
    ];
    expect(keep(jobs, { site: "greenhouse" })).toEqual(["gh", "li"]);
    expect(keep(jobs, { site: "linkedin" })).toEqual(["li"]);
  });

  it("matches where a job came from by its words", () => {
    const jobs = [
      job({ id: "via", source: "mail_alert", source_kind: "job_alert" }),
      job({ id: "old", source: "mail_alert", source_kind: null }),
      job({ id: "paste" }),
    ];
    expect(keep(jobs, { source: "Job alert email" })).toEqual(["via", "old"]);
    expect(keep(jobs, { source: "Pasted link" })).toEqual(["paste"]);
  });

  it("compares employer match, block reason, rewrite level and apply mode", () => {
    const jobs = [
      job({ id: "a", employer_match_state: "matched", rewrite_level: 0, apply_mode_at_decision: "copilot" }),
      job({ id: "b", block_reason: "captcha_present", rewrite_level: 2, apply_mode_at_decision: "auto_all" }),
      job({ id: "c" }),
    ];
    expect(keep(jobs, { match: "matched" })).toEqual(["a"]);
    expect(keep(jobs, { block: "captcha_present" })).toEqual(["b"]);
    expect(keep(jobs, { rewrite: "0" })).toEqual(["a"]);
    expect(keep(jobs, { mode: "auto_all" })).toEqual(["b"]);
  });

  it("counts days from the change, else the application, and for Applied from the application alone", () => {
    const jobs = [
      job({ id: "c3", status_changed_at: daysAgo(3) }),
      job({ id: "c20", status_changed_at: daysAgo(20) }),
      job({ id: "c60", status_changed_at: daysAgo(60) }),
      job({ id: "s5", status_changed_at: null, submitted_at: daysAgo(5) }),
      job({ id: "s40", status_changed_at: daysAgo(1), submitted_at: daysAgo(40) }),
      job({ id: "none", status_changed_at: null }),
      job({ id: "bad", status_changed_at: "not a date" }),
    ];
    expect(keep(jobs, { when: "changed_7" })).toEqual(["c3", "s5", "s40"]);
    expect(keep(jobs, { when: "changed_30" })).toEqual(["c3", "c20", "s5", "s40"]);
    expect(keep(jobs, { when: "changed_90" })).toEqual(["c3", "c20", "c60", "s5", "s40"]);
    expect(keep(jobs, { when: "stale_30" })).toEqual(["c60"]);
    expect(keep(jobs, { when: "applied_7" })).toEqual(["s5"]);
    expect(keep(jobs, { when: "applied_90" })).toEqual(["s5", "s40"]);
  });

  it("wants every filter that is set to agree", () => {
    const jobs = [
      job({ id: "wait", status: "needs_input" }),
      job({ id: "sent", status: "submitted" }),
      job({ id: "elsewhere", status: "needs_input", target: "lever" }),
      job({ id: "designer", title: "Designer" }),
    ];
    expect(keep(jobs, { site: "greenhouse", attention: true })).toEqual(["wait", "designer"]);
    expect(keep(jobs, { site: "greenhouse", attention: true, q: "data" })).toEqual(["wait"]);
  });

  it("hides skipped jobs until they are asked for", () => {
    const jobs = [job({ id: "open" }), job({ id: "skipped", status: "skipped" })];
    expect(keep(jobs, {})).toEqual(["open"]);
    expect(keep(jobs, { skipped: true })).toEqual(["open", "skipped"]);
    expect(keep(jobs, { status: "skipped" })).toEqual(["skipped"]);
  });
});

describe("the choices", () => {
  it("offers any status, then the groups and the statuses that are there, in board order", () => {
    const jobs = ["rejected", "submitted", "queued", "needs_input"].map((status) => job({ status }));
    expect(statusOptions(jobs, "").map(([value]) => value)).toEqual([
      "",
      "group:progress",
      "group:employer",
      "group:closed",
      "needs_input",
      "queued",
      "submitted",
      "rejected",
    ]);
  });

  it("keeps what is chosen among the choices when no job has it any more", () => {
    const values = (current: string) => statusOptions([job()], current).map(([value]) => value);
    expect(values("offer")).toContain("offer");
    expect(values("group:closed")).toContain("group:closed");
    expect(values("stage:review")).toContain("stage:review");
    expect(values("")).not.toContain("stage:review");
  });

  it("offers another filter only where it can narrow the list", () => {
    const same = [job(), job()];
    expect(moreOptions("site", same, "")).toBeNull();
    expect(moreOptions("fit", same, "")).toBeNull();
    expect(moreOptions("site", [job(), job({ target: "lever" })], "")).toEqual([
      ["", "Any site"],
      ["greenhouse", "Greenhouse"],
      ["lever", "Lever"],
    ]);
    // One job with a reason, one without: that is two kinds.
    expect(moreOptions("block", [job(), job({ block_reason: "captcha_present" })], "")).toHaveLength(2);
    expect(moreOptions("site", same, "lever")?.map(([value]) => value)).toContain("lever");
  });

  it("offers 40 and up where there are only strong and unscored jobs", () => {
    const values = moreOptions("fit", [job({ fit_score: 90 }), job()], "")?.map(([value]) => value);
    expect(values).toEqual(["", "strong", "fair", "unscored"]);
  });

  it("offers Applied windows once something was sent", () => {
    const has = (jobs: Application[]) => moreOptions("when", jobs, "")?.some(([value]) => value === "applied_7");
    expect(has([job()])).toBe(false);
    expect(has([job({ submitted_at: daysAgo(1) })])).toBe(true);
  });
});

describe("the result line", () => {
  it("says how much is left, and what the downloads and the filters cover", () => {
    expect(resultLine(1, 1, 1)).toBe("Showing 1 of 1 job. Downloads include every job.");
    expect(resultLine(3, 500, 612)).toBe(
      "Showing 3 of 500 jobs. Downloads include every job. Filters cover the 500 most recently updated jobs.",
    );
  });

  it("says without a filter that the list is cut, and nothing when it is whole", () => {
    expect(resultLine(null, 20, 20)).toBe("");
    expect(resultLine(null, 500, 612)).toBe(
      "These are the 500 most recently updated of 612 jobs. Downloads include every job.",
    );
  });
});
