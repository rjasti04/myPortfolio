import { describe, expect, it } from "vitest";
import {
  ageOf,
  columnsOf,
  nameOf,
  shortNameOf,
  STATUS_ORDER,
  titleOf,
  totalsOf,
  trailStep,
  turnOf,
} from "@/domain/jobs";
import { BOARD_COLUMN_OF, STATUSES } from "@/domain/labels";
import { DEFAULT_SORT, firstWay, sortJobs, SORTS } from "@/domain/sort";
import { daysAgo, job, NOW } from "../stand-in";

describe("names", () => {
  it("uses the title, else the link's host, else the company", () => {
    expect(nameOf(job({ title: "Data Engineer", company: "Acme" }))).toBe("Data Engineer · Acme");
    expect(titleOf({ title: " ", apply_url: "https://jobs.example.com/1", company: "Acme" })).toBe(
      "Job at jobs.example.com",
    );
    expect(titleOf({ title: null, apply_url: "nonsense", company: "Acme" })).toBe("Job at Acme");
    expect(titleOf({})).toBe("Untitled job");
    expect(shortNameOf({ title: null, company: null })).toBe("An application");
  });
});

describe("the age", () => {
  it("counts from the last change, else from the application", () => {
    expect(ageOf({ status_changed_at: daysAgo(3), submitted_at: daysAgo(9) }, NOW)?.short).toBe("3d");
    expect(ageOf({ status_changed_at: null, submitted_at: daysAgo(1) }, NOW)).toMatchObject({
      short: "1d",
      long: "1 day in this status",
    });
    expect(ageOf({ status_changed_at: daysAgo(0.1), submitted_at: null }, NOW)?.long).toBe("2 hours in this status");
    // A clock that is ahead of the server's.
    expect(ageOf({ status_changed_at: daysAgo(-1), submitted_at: null }, NOW)?.short).toBe("now");
    expect(ageOf({ status_changed_at: null, submitted_at: null }, NOW)).toBeNull();
  });
});

describe("the statuses", () => {
  it("each have a place in the order, a column and a colour", () => {
    expect([...STATUS_ORDER].sort()).toEqual(Object.keys(STATUSES).sort());
    for (const status of STATUS_ORDER) {
      expect(BOARD_COLUMN_OF[status], status).toBeDefined();
      expect(turnOf(status), status).toBeDefined();
    }
  });

  it("walk along the trail and leave it when closed", () => {
    const steps = ["queued", "tailoring", "ready_for_review", "submitted", "responded", "interviewing", "offer"];
    expect(steps.map(trailStep)).toEqual([0, 1, 1, 2, 3, 4, 5]);
    expect(trailStep("rejected")).toBe(-1);
  });
});

describe("counts", () => {
  it("add up from the server's, not from the jobs it sent", () => {
    const counts = { needs_input: 4, tailoring: 1, submitted: 3, rejected: 7 };
    expect(totalsOf(counts)).toEqual({ all: 15, inProgress: 5, withEmployer: 3, needUser: 4 });
    const columns = columnsOf([job({ status: "submitted" })], counts);
    expect(columns).toHaveLength(8);
    expect(columns.map(({ count }) => count)).toEqual([0, 5, 0, 0, 3, 0, 0, 7]);
    expect(columns.find(({ id }) => id === "applied")?.jobs).toHaveLength(1);
  });
});

describe("sorting", () => {
  const jobs = [
    job({ id: "a", status: "submitted", company: "Zeta", fit_score: 10, status_changed_at: daysAgo(1) }),
    job({ id: "b", status: "needs_input", company: null, fit_score: null, status_changed_at: daysAgo(5) }),
    job({ id: "c", status: "submitted", company: "Acme", fit_score: 90, status_changed_at: daysAgo(3) }),
  ];
  const ids = (sort: Parameters<typeof sortJobs>[1]) => sortJobs(jobs, sort).map(({ id }) => id);

  it("starts with what needs the user, and keeps the server's order within a status", () => {
    expect(ids(DEFAULT_SORT)).toEqual(["b", "a", "c"]);
  });

  it("puts a job without the value last, whichever way", () => {
    expect(ids(firstWay("fit"))).toEqual(["c", "a", "b"]);
    expect(ids({ by: "fit", isDown: false })).toEqual(["a", "c", "b"]);
    expect(ids(firstWay("company"))).toEqual(["c", "a", "b"]);
    expect(ids(firstWay("changed"))).toEqual(["a", "c", "b"]);
  });

  it("offers each way once", () => {
    expect(new Set(SORTS.map(([, sort]) => JSON.stringify(sort))).size).toBe(SORTS.length);
  });
});
