import { describe, expect, it } from "vitest";
import {
  answerText,
  bySection,
  describeEvent,
  payOf,
  postingLink,
  sentClaims,
  sponsorText,
  stagesOf,
  stepsOf,
  submitterOf,
  titleOfDetail,
  savedFor,
} from "@/domain/detail";
import { claimReasons, fallbackReasonLabel, flagLabel, STATUSES } from "@/domain/labels";
import type { Answer } from "@/api/types";
import { change, daysAgo, detail, event, plannedAnswer, posting, savedAnswer, sponsors } from "../stand-in";

describe("the posting's address", () => {
  it("is where to apply, else where it was found, and only ever a web address", () => {
    const at = (patch: object) =>
      detail("queued", { posting: posting(patch) }, { apply_url: "https://listed.example/" });
    expect(postingLink(at({}))).toBe("https://jobs.ashbyhq.com/tailspin/1/application");
    expect(postingLink(at({ apply_url: null }))).toBe("https://listed.example/");
    const none = detail(
      "queued",
      { posting: posting({ apply_url: "data:text/html,x", canonical_url: "javascript:x", shared_url: " " }) },
      { apply_url: "file:///etc/passwd" },
    );
    expect(postingLink(none)).toBeNull();
  });

  it("stands in for a title that is missing", () => {
    const nameless = detail("queued", { posting: posting({ title: "  " }) }, { title: null });
    expect(titleOfDetail(nameless)).toBe("Job at jobs.ashbyhq.com");
  });
});

it.each([
  [["150000.00", "180000.00", "USD"], "$150,000 to $180,000"],
  [["150000.00", "150000.00", "USD"], "$150,000"],
  [["150000", null, "USD"], "From $150,000"],
  [[null, "90000", "GBP"], "Up to £90,000"],
  [["90000", null, null], "From 90,000"],
  [["90000", null, "not a currency"], "From 90,000 not a currency"],
  [["0", "0", "USD"], null],
  [["soon", null, "USD"], null],
])("writes the pay %j as %s", ([salary_min, salary_max, salary_currency], text) => {
  expect(payOf(posting({ salary_min, salary_max, salary_currency }))).toBe(text);
});

describe("the steps", () => {
  it("puts what the job waits for first", () => {
    expect(stepsOf(detail("ready_for_review"))).toEqual({ steps: ["approve", "tailor", "skip"], first: "approve" });
    expect(stepsOf(detail("queued")).first).toBe("tailor");
    expect(stepsOf(detail("scheduled")).first).toBeNull();
  });

  it("has nothing to approve without a resume, and nothing the server does not offer", () => {
    expect(stepsOf(detail("ready_for_review", { package: null }))).toEqual({
      steps: ["tailor", "skip"],
      first: "tailor",
    });
    expect(stepsOf(detail("ready_for_review", { allowed_actions: ["skip", "launch"] })).steps).toEqual(["skip"]);
  });
});

it("says who submits it, for as long as it is to be submitted", () => {
  expect(submitterOf(detail("ready_for_review"), null)).toBe("You submit this on the employer's site.");
  const bot = (status: string) => detail(status, { executor: "form_bot" });
  expect(submitterOf(bot("ready_for_review"), null)).toBe("Hunter will submit this once you approve it.");
  expect(submitterOf(bot("scheduled"), "24 Dec, 09:00")).toBe("Hunter will submit this at 24 Dec, 09:00.");
  expect(submitterOf(bot("submitted"), null)).toBeNull();
});

describe("the way so far", () => {
  const is = (status: string, events = [event({ created_at: daysAgo(9) })]) =>
    stagesOf(detail(status, { events })).map((stage) => stage.is);

  it.each(Object.keys(STATUSES))("has six stages at %s, with at most one the job is at", (status) => {
    const stages = is(status);
    expect(stages).toHaveLength(6);
    expect(stages.filter((stage) => stage === "here").length).toBeLessThanOrEqual(1);
    // What lies ahead is at the end.
    expect(stages.join(" ")).toMatch(/^(done ?)*(here ?)?(ahead ?)*$/);
  });

  it("ends for a closed job where it was before that", () => {
    const events = [
      event({ created_at: daysAgo(9) }),
      event({ to_status: "interviewing", created_at: daysAgo(3) }),
      event({ to_status: "rejected", created_at: daysAgo(1) }),
    ];
    expect(is("rejected", events)).toEqual(["done", "done", "done", "done", "done", "ahead"]);
    expect(is("rejected", [])).toEqual(["done", "ahead", "ahead", "ahead", "ahead", "ahead"]);
  });
});

it("tells an event in words", () => {
  const say = (patch: object) => Object.values(describeEvent(event(patch)));
  expect(say({ from_status: "queued", to_status: "tailoring", actor: "user" })).toEqual([
    "Queued → Tailoring",
    "by you",
  ]);
  expect(say({ to_status: "queued", actor: "mail" })).toEqual(["Queued", "by your email"]);
  // A word this app has not learnt yet.
  expect(say({ event_type: "moon_landing", actor: "nightly_job" })).toEqual(["Moon landing", "by Nightly job"]);
});

it("knows which claims went out without a tick", () => {
  const claims = [{ id: "c", text: "Led 12.", reason: "new_number" }];
  const auto = (details: object) => event({ event_type: "auto_approved", details });
  expect(sentClaims([auto({ autonomous: true, unconfirmed_claims: claims })])).toEqual(claims);
  expect(sentClaims([auto({ autonomous: true })])).toEqual([]);
  expect(sentClaims([auto({ autonomous: false, unconfirmed_claims: claims }), event()])).toBeNull();
});

it("puts changes under their part of the resume, in its order", () => {
  const parts = bySection([
    change({ section_label: "Summary" }),
    change({ section_label: null, section: "work_history" }),
    change({ section_label: "Summary", kind: "added" }),
  ]);
  expect(parts.map(({ name, changes }) => [name, changes.length])).toEqual([
    ["Summary", 2],
    ["Work history", 1],
  ]);
});

it.each([
  ["Yes", "Yes"],
  [false, "No"],
  [0, "0"],
  [["Python", true], "Python, Yes"],
  [{ from: 1 }, '{"from":1}'],
  ["", "—"],
  [null, "—"],
])("writes the answer %j as %s", (value, text) => {
  expect(answerText(value)).toBe(text);
});

it("says what the H-1B records hold", () => {
  expect(sponsorText(sponsors())).toBe(
    "TAILSPIN ENERGY LLC (TX). FY2025: 1,120 H-1B approvals (USCIS H-1B Employer Data Hub); FY2025: 1 LCA certified (DOL LCA disclosure data).",
  );
  const imports = [2023, 2025].map((fiscal_year) => ({ source: "uscis_hub", fiscal_year }));
  expect(sponsorText(sponsors({ match: "none", employers: [], imports }))).toBe(
    "No match for Tailspin Energy in USCIS H-1B Employer Data Hub, FY2023-FY2025.",
  );
  expect(sponsorText(sponsors({ match: "none", employers: [], imports: [] }))).toBe("");
});

it.each([
  ["technology:Kafka", "New technology: Kafka"],
  ["number:40%", "New number: 40%"],
  ["number:", "New number"],
  ["odd_flag", "Odd flag"],
])("names the flag %s", (flag, name) => {
  expect(flagLabel(flag)).toBe(name);
});

it.each([
  ["new_technology", "New technology"],
  ["new_number_scope_verb;not_in_source", "New number, new scope verb and not supported by your resume"],
  ["new_moon", "New moon"],
  ["", ""],
])("says why a claim is unverified: %s", (reason, words) => {
  expect(claimReasons(reason)).toBe(words);
});

it("always has words for a fallback", () => {
  expect(fallbackReasonLabel("something_new")).toBe("Something new");
});

describe("the saved answer that would be sent", () => {
  const planned = plannedAnswer({ question_key: "form:3f2a", question_text: "Are you a protected veteran? *" });
  const saved = (question_key: string, scope: string, question_text: string | null = null) =>
    savedAnswer({ question_key, scope, question_text, value: `${question_key} ${scope}` });
  const find = (answers: Answer[], company: string | null = "acme") =>
    savedFor(planned, answers, company)?.value ?? null;
  const words = "Are you a  Protected veteran";

  it("is the employer's own before the one for all", () => {
    const answers = [saved("form:3f2a", "global"), saved("form:3f2a", "company:acme")];
    expect(find(answers)).toBe("form:3f2a company:acme");
    expect(find(answers, "contoso")).toBe("form:3f2a global");
    expect(find(answers, null)).toBe("form:3f2a global");
  });

  it("is never one that was saved for another employer", () => {
    expect(find([saved("form:3f2a", "company:contoso"), saved("veteran", "company:contoso", words)])).toBeNull();
  });

  it("may be to the same question under another name, once there is none under its own", () => {
    const [everyone, own] = [saved("veteran", "global", words), saved("veteran", "company:acme", words)];
    expect(find([everyone])).toBe("veteran global");
    expect(find([everyone, own])).toBe("veteran company:acme");
    expect(find([own, saved("form:3f2a", "global")])).toBe("form:3f2a global");
    expect(find([saved("veteran", "global", "Are you a veteran?")])).toBeNull();
    // Of two in the same words, the server's last.
    expect(find([everyone, saved("veteran_us", "global", words)])).toBe("veteran_us global");
  });

  it("compares words as the server does", () => {
    const street = plannedAnswer({ question_key: "form:1", question_text: "Straße, Nr. (２)" });
    const answers = [saved("street", "global", "STRASSE NR 2")];
    expect(savedFor(street, answers, null)?.question_key).toBe("street");
  });
});
