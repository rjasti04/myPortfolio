import { within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { JobDetail } from "@/api/types";
import {
  applications,
  CLAIMS,
  daysAgo,
  detail,
  DOCUMENTS,
  event,
  job,
  outreach,
  posting,
  resumeFile,
  savedAnswer,
  sponsors,
  tailored,
} from "../stand-in";
import { address, heading, later, open, screen, settle, status, waitFor } from "./page";

const JOB = "GET /hunter/applications/job-4";
const SHA = "a".repeat(64);
const post = (action: string) => `POST /hunter/applications/job-4/${action}`;

/** Opens the page of one job. The server's answers can be replaced one by one. */
async function openJob(shown: JobDetail, answers: Parameters<typeof open>[1] = {}) {
  const page = await open("/jobs/job-4", {
    [JOB]: shown,
    "GET /hunter/documents": DOCUMENTS,
    "GET /hunter/sponsors/lookup?application_id=job-4": sponsors(),
    ...answers,
  });
  await screen.findByRole("heading", { name: "Next step" });
  return page;
}

const panel = (name: string | RegExp) => screen.getByRole("region", { name });
const next = () => within(panel(/^Next step/));
const button = (name: string | RegExp) => next().getByRole("button", { name });
const confirm = (name: string) => within(screen.getByRole("alertdialog")).getByRole("button", { name });
const bodies = (sent: { json: unknown }[]) => sent.map(({ json }) => json);

describe("the head of the page", () => {
  it("says what the job is, where it is up to, and leads to the posting", async () => {
    await openJob(detail("ready_for_review"));
    expect(await heading("Staff Data Engineer")).toBeVisible();
    expect(document.title).toContain("Staff Data Engineer");
    expect(screen.getByText("Tailspin Energy")).toBeVisible();
    const link = screen.getByRole("link", { name: /Open posting/ });
    expect(link).toHaveAttribute("href", "https://jobs.ashbyhq.com/tailspin/1/application");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");

    const facts = Object.fromEntries(
      [...document.querySelectorAll("dl > div")].map((fact) => [
        fact.querySelector("dt")?.textContent,
        fact.querySelector("dd")?.textContent,
      ]),
    );
    expect(facts).toMatchObject({
      Location: "Austin, TX; Denver, CO",
      Workplace: "Hybrid",
      Type: "Full time",
      Pay: "$170,000 to $205,000",
      Source: "Via job alert email · Ashby",
      Fit: "88 of 100",
    });
    expect(await screen.findByText("H-1B record")).toBeVisible();
    expect(screen.getByText(/TAILSPIN ENERGY LLC \(TX\)\. FY2025: 1,120 H-1B approvals/)).toBeInTheDocument();
    expect(screen.getByText("flink")).toBeInTheDocument();
  });

  it("does without what is not known", async () => {
    const bare = posting({
      locations: [],
      workplace_type: null,
      employment_type: null,
      salary_min: null,
      salary_max: null,
      fit_detail: null,
      canonical_url: null,
      apply_url: "javascript:alert(1)",
    });
    await openJob(detail("queued", { posting: bare, package: null }, { fit_score: null, apply_url: null }), {
      "GET /hunter/sponsors/lookup?application_id=job-4": status(500, "No"),
    });
    expect([...document.querySelectorAll("dt")].map(({ textContent }) => textContent)).toEqual(["Source"]);
    // Only a web address is a link.
    expect(screen.queryByRole("link", { name: /Open posting/ })).toBeNull();
    expect(screen.queryByText(/Why this fit/)).toBeNull();
    expect(screen.getByText("No tailored resume yet.")).toBeVisible();
  });

  it("says so when there is no such job", async () => {
    await open("/jobs/job-4", { [JOB]: status(404, "Application not found") });
    expect(await heading("This job is not here")).toBeVisible();
    expect(screen.getByRole("link", { name: "See all jobs" })).toHaveAttribute("href", "/hunter/jobs");
  });

  it("offers to try again when it could not be loaded, under the name the list knows", async () => {
    const { user, routes } = await open("/jobs/job-4", {
      "GET /hunter/applications": applications([job({ id: "job-4", title: "Staff Data Engineer" })]),
      "GET /hunter/documents": DOCUMENTS,
      "GET /hunter/sponsors/lookup?application_id=job-4": sponsors(),
      [JOB]: status(503, "Try later"),
    });
    expect(await screen.findByText("This job could not be loaded.")).toBeVisible();
    expect(await heading("Staff Data Engineer")).toBeVisible();
    routes[JOB] = detail("submitted");
    await user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { name: "Next step" })).toBeVisible();
  });

  it("asks for an address with odd characters as one name", async () => {
    const { sent } = await open("/jobs/..%2F..%2Fauth%2Fme", {
      "GET /hunter/applications/..%2F..%2Fauth%2Fme": status(422, "Not an id"),
    });
    expect(await heading("This job is not here")).toBeVisible();
    expect(sent.filter(({ route }) => route === "GET /auth/me")).toHaveLength(1);
  });
});

describe("the next step", () => {
  /** [status, button, the question's button, action, body, the status after, what is said] */
  const STEPS: [string, string, string | null, string, object, string, string][] = [
    ["queued", "Tailor again", null, "tailor", { rewrite_level: 2 }, "ready_for_review", "The tailored resume for"],
    ["scheduled", "Unschedule", null, "unschedule", {}, "ready_for_review", "Taken off the schedule."],
    ["awaiting_submission", "I applied", "Mark applied", "applied", {}, "submitted", "Marked as applied."],
    ["submitted", "Record outcome", null, "outcome", { outcome: "responded" }, "responded", "Outcome recorded:"],
    ["offer", "Record outcome", "Record Rejected", "outcome", { outcome: "rejected" }, "rejected", "Outcome recorded:"],
    [
      "submit_uncertain",
      "It was submitted",
      "It was submitted",
      "resolve-uncertain",
      { outcome: "submitted" },
      "submitted",
      "Marked as submitted.",
    ],
    [
      "submit_uncertain",
      "It was not submitted",
      "It was not submitted",
      "resolve-uncertain",
      { outcome: "not_submitted" },
      "ready_for_review",
      "Back in Ready for review.",
    ],
  ];

  it.each(STEPS)("at %s: %s", async (from, name, question, action, json, to, said) => {
    const { user, to: sentTo } = await openJob(detail(from, {}, { version: 7 }), { [post(action)]: detail(to) });
    // The one thing the job waits for comes first.
    expect(next().getAllByRole("button")[0]).toHaveAccessibleName(
      name === "It was not submitted" ? "It was submitted" : name,
    );
    await user.click(button(name));
    if (question) {
      expect(sentTo(post(action))).toEqual([]);
      await user.click(confirm(question));
    }
    expect(await screen.findByText(new RegExp(`^${said}`))).toBeVisible();
    expect(bodies(sentTo(post(action)))).toEqual([{ ...json, version: 7 }]);
    // The button is gone, and the reader is still in the same place.
    await waitFor(() => expect(document.activeElement).not.toBe(document.body));
  });

  it("does nothing when the question is answered with no", async () => {
    const { user, to } = await openJob(detail("awaiting_submission"));
    await user.click(button("I applied"));
    await user.click(confirm("Cancel"));
    await settle();
    expect(to(post("applied"))).toEqual([]);
    expect(button("I applied")).toHaveFocus();
  });

  it("reopens a closed job as what the user picks", async () => {
    const closed = detail("rejected", {}, { allowed_moves: ["submitted", "interviewing"], version: 3 });
    const { user, to } = await openJob(closed, { [post("move")]: detail("interviewing") });
    await user.selectOptions(next().getByRole("combobox", { name: "Reopen as" }), "interviewing");
    await user.click(button("Reopen"));
    expect(await screen.findByText("Reopened as Interviewing.")).toBeVisible();
    expect(bodies(to(post("move")))).toEqual([{ to: "interviewing", version: 3 }]);
  });

  it("skips without a question, and takes it back", async () => {
    const skipped = detail("skipped", { allowed_actions: ["reopen", "undo"] }, { version: 2 });
    const { user, to } = await openJob(detail("queued", {}, { version: 1 }), {
      [post("skip")]: skipped,
      [post("undo")]: detail("queued", {}, { version: 3 }),
    });
    await user.click(button("Skip this job"));
    expect(await screen.findByText("Skipped. It is now under Closed.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Undo: move Staff Data Engineer back" }));
    expect(await screen.findByText("Move undone.")).toBeVisible();
    expect(bodies(to(post("undo")))).toEqual([{ version: 2 }]);
  });

  it("offers the employer's own site when that was found late", async () => {
    const late = detail("ready_for_review", {
      posting: posting({ employer_match_state: "late", employer_target: "greenhouse" }),
    });
    const { user, to } = await openJob(late, { [post("employer-switch")]: detail("queued") });
    expect(next().getByText(/also on the employer's own site \(Greenhouse\)/)).toBeVisible();
    await user.click(button("Switch to employer site"));
    expect(await screen.findByText(/^Switched to the employer's site/)).toBeVisible();
    expect(bodies(to(post("employer-switch")))).toEqual([{ version: late.application.version }]);
  });

  it("shows only what the server allows", async () => {
    await openJob(detail("submitting", { allowed_actions: [], executor: "form_bot" }));
    expect(next().queryAllByRole("button")).toEqual([]);
    expect(next().getByText("Hunter will submit this.")).toBeVisible();
  });

  it("loads the job again when it changed meanwhile, and says why nothing happened", async () => {
    const { user, routes, to } = await openJob(detail("scheduled"), {
      [post("unschedule")]: () => {
        routes[JOB] = detail("submitted");
        return status(409, "version_conflict");
      },
    });
    await user.click(button("Unschedule"));
    expect(
      await next().findByText("This application changed since it was loaded. It has been reloaded; try again."),
    ).toBeVisible();
    await waitFor(() => expect(button("Record outcome")).toBeVisible());
    expect(to(JOB)).toHaveLength(2);
  });

  it("sends a step once, however often it is pressed", async () => {
    const { answer, give } = later<JobDetail>();
    const { user, to } = await openJob(detail("scheduled"), { [post("unschedule")]: () => answer });
    await user.click(button("Unschedule"));
    await user.click(button(/Unschedule/));
    give(detail("ready_for_review"));
    expect(await screen.findByText(/^Taken off the schedule/)).toBeVisible();
    expect(to(post("unschedule"))).toHaveLength(1);
  });
});

describe("approving", () => {
  const withClaims = detail("ready_for_review", { package: tailored({ unverified_claims: CLAIMS }) }, { version: 5 });

  it("waits until every claim is confirmed, and names what was on screen", async () => {
    const { user, to } = await openJob(withClaims, { [post("approve")]: detail("awaiting_submission") });
    expect(button("Approve")).toBeDisabled();
    expect(next().getByText("0 of 2 claims confirmed.")).toBeVisible();
    await user.keyboard("{Control>}{Enter}{/Control}");

    // The way to the first open one, and then to the next.
    const claims = within(panel(/^Unverified claims/));
    Element.prototype.scrollIntoView = vi.fn();
    await user.click(button("Confirm 2 claims first"));
    const [first, second] = claims.getAllByRole("checkbox") as [HTMLElement, HTMLElement];
    expect(first).toHaveFocus();
    await user.click(first);
    expect(button("Approve")).toBeDisabled();
    await user.click(button("Confirm 1 claim first"));
    expect(second).toHaveFocus();
    await user.click(second);
    expect(claims.getByRole("status")).toHaveTextContent("2 of 2 claims confirmed");

    expect(to(post("approve"))).toEqual([]);
    await user.click(button("Approve"));
    expect(await screen.findByText(/^Approved\. Submit it on the employer's site/)).toBeVisible();
    expect(bodies(to(post("approve")))).toEqual([
      { package_sha256: SHA, accepted_claims: ["claim-1", "claim-2"], version: 5 },
    ]);
  });

  it("confirms them all at once, and one can be taken back", async () => {
    const { user } = await openJob(withClaims);
    await user.click(screen.getByRole("button", { name: "I've read them all: confirm all" }));
    expect(button("Approve")).toBeEnabled();
    await user.click(screen.getByRole("checkbox", { name: /^Cut the cost/ }));
    expect(button("Approve")).toBeDisabled();
  });

  const refresh = () => screen.getAllByRole("button", { name: "Refresh" })[0] as HTMLElement;
  const built = () => screen.getByRole("checkbox", { name: /^Built a streaming/ });

  it("starts over when the package was changed elsewhere, and says so", async () => {
    const { user, routes, to } = await openJob(withClaims, { [post("approve")]: detail("awaiting_submission") });
    await user.click(built());
    await user.click(refresh());
    await settle();
    expect(built()).toBeChecked();

    const other = "b".repeat(64);
    routes[JOB] = detail("ready_for_review", {
      package: tailored({ document_id: "copy-2", package_sha256: other, unverified_claims: CLAIMS }),
    });
    await user.click(refresh());
    expect(await next().findByText(/^This package changed since you opened it/)).toBeVisible();
    expect(built()).not.toBeChecked();

    // With its claims confirmed it still waits for somebody to say that they saw it.
    await user.click(screen.getByRole("button", { name: "I've read them all: confirm all" }));
    expect(button("Approve")).toBeDisabled();
    expect(button("Approve")).toHaveAccessibleDescription("Look through the new package first.");
    (document.activeElement as HTMLElement).blur();
    await user.keyboard("{Control>}{Enter}{/Control}");
    expect(to(post("approve"))).toEqual([]);

    await user.click(button("I have looked through it"));
    expect(next().queryByText(/^This package changed/)).toBeNull();
    await user.click(button("Approve"));
    await waitFor(() => expect(bodies(to(post("approve")))).toMatchObject([{ package_sha256: other }]));
  });

  it("starts over with another copy of the same package, which is no news", async () => {
    const { user, routes } = await openJob(withClaims);
    await user.click(built());
    routes[JOB] = detail("ready_for_review", {
      package: tailored({ document_id: "copy-2", unverified_claims: CLAIMS }),
    });
    await user.click(refresh());
    await waitFor(() => expect(built()).not.toBeChecked());
    expect(next().queryByText(/^This package changed/)).toBeNull();
    await user.click(built());
    expect(built()).toBeChecked();
  });

  it("is as wary of a package that comes after none", async () => {
    const { user, routes } = await openJob(detail("ready_for_review"));
    routes[JOB] = detail("queued", { package: null });
    await user.click(refresh());
    expect(await screen.findByText("No tailored resume yet.")).toBeVisible();

    routes[JOB] = detail("ready_for_review", { package: tailored({ package_sha256: "b".repeat(64) }) });
    await user.click(refresh());
    expect(await next().findByText(/^This package changed since you opened it/)).toBeVisible();
    expect(button("Approve")).toBeDisabled();
  });

  it("takes the first package of a job as it is", async () => {
    const { user, routes } = await openJob(detail("tailoring", { package: null }));
    routes[JOB] = detail("ready_for_review");
    await user.click(refresh());
    await waitFor(() => expect(button("Approve")).toBeEnabled());
  });

  it("shows the package that got in the way of an approval, to be looked at first", async () => {
    const { user, routes } = await openJob(detail("ready_for_review"), {
      [post("approve")]: () => {
        routes[JOB] = detail("ready_for_review", { package: tailored({ package_sha256: "b".repeat(64) }) });
        return status(409, "snapshot_mismatch");
      },
    });
    await user.click(button("Approve"));
    expect(await next().findByText(/^This package changed since you opened it/)).toBeVisible();
    expect(next().getByRole("alert")).toBeVisible();
    expect(button("Approve")).toBeDisabled();
  });

  it("takes Ctrl or ⌘ with Enter, but not where that means something else", async () => {
    const { user, to } = await openJob(detail("ready_for_review", { executor: "form_bot" }), {
      [post("approve")]: detail("scheduled", { executor: "form_bot" }),
    });
    screen.getByRole("link", { name: /Open posting/ }).addEventListener("click", (click) => click.preventDefault());
    screen.getByRole("link", { name: /Open posting/ }).focus();
    await user.keyboard("{Control>}{Enter}{/Control}");
    button("Skip this job").focus();
    // The button is pressed by its own Enter; that is not an approval.
    await user.keyboard("{Meta>}{/Meta}");
    expect(to(post("approve"))).toEqual([]);

    (document.activeElement as HTMLElement).blur();
    await user.keyboard("{Enter}");
    expect(to(post("approve"))).toEqual([]);
    await user.keyboard("{Meta>}{Enter}{/Meta}");
    expect(await screen.findByText("Approved. Hunter will submit it at the next open slot.")).toBeVisible();
    expect(to(post("approve"))).toHaveLength(1);
  });

  it("lists the claims without boxes once it is approved", async () => {
    await openJob(detail("awaiting_submission", { package: tailored({ unverified_claims: CLAIMS }) }));
    const claims = within(panel(/^Unverified claims/));
    expect(claims.getByText("New number, new scope verb and not supported by your resume")).toBeVisible();
    expect(claims.queryAllByRole("checkbox")).toEqual([]);
  });
});

describe("tailoring", () => {
  it("uses the resume and the level that were picked", async () => {
    const { user, to } = await openJob(detail("queued", { package: null }, { version: 1, rewrite_level: null }), {
      [post("tailor")]: detail("ready_for_review"),
    });
    const base = await next().findByRole("combobox", { name: "Base resume" });
    expect([...base.querySelectorAll("option")].map(({ textContent }) => textContent)).toEqual([
      "Default resume",
      "Data roles 2026 (default)",
      "Platform.docx",
    ]);
    await user.selectOptions(base, "resume-2");
    expect(next().getByRole("combobox", { name: "Rewrite level" })).toHaveDisplayValue("Profile default");
    await user.selectOptions(next().getByRole("combobox", { name: "Rewrite level" }), "1");
    await user.click(button("Tailor resume"));
    expect(await screen.findByText("The tailored resume for Staff Data Engineer is ready.")).toBeVisible();
    expect(bodies(to(post("tailor")))).toEqual([{ master_document_id: "resume-2", rewrite_level: 1, version: 1 }]);
  });

  it("asks for the level that was wanted, not the one it fell back to", async () => {
    const verification = {
      ...tailored().verification,
      tailoring: { requested_level: 3, applied_level: 1, fallback_reason: "model_error", jd_truncated: true },
    };
    const { user } = await openJob(detail("ready_for_review", { package: tailored({ verification }) }));
    expect(screen.getByText(/You asked for L3, but this resume is L1/)).toBeVisible();
    expect(screen.getByText(/exceeded 30,000 characters/)).toBeVisible();
    // It is not what the job waits for, so it is folded.
    await user.click(next().getByText("Tailor it again"));
    expect(next().getByRole("combobox", { name: "Rewrite level" })).toHaveValue("3");
  });

  it("says what it takes, and what it waits for when it could not finish", async () => {
    const { answer, give } = later<JobDetail>();
    const { user } = await openJob(detail("queued", { package: null }), { [post("tailor")]: () => answer });
    await user.click(button("Tailor resume"));
    expect(next().getByRole("status")).toHaveTextContent("Tailoring your resume. This can take a while");
    give(detail("needs_input", { package: null }, { block_reason: "jd_text_required" }));
    expect(await screen.findByText("Waiting on: Paste the job description.")).toBeVisible();
    expect(next().getByRole("textbox", { name: "Job description" })).toBeVisible();
  });

  it("loads the job again when it failed: the server has parked it", async () => {
    const { user, routes } = await openJob(detail("queued", { package: null }), {
      [post("tailor")]: () => {
        routes[JOB] = detail("needs_input", { package: null }, { block_reason: "no_master_resume" });
        return status(502, "The model did not answer.");
      },
    });
    await user.click(button("Tailor resume"));
    expect(await next().findByText("The model did not answer.")).toBeVisible();
    expect(await next().findByText(/^Waiting on:/)).toBeVisible();
  });

  it("tells a reader who went on that it is done, and how to get there", async () => {
    const { answer, give } = later<JobDetail>();
    const { user } = await openJob(detail("queued", { package: null }), { [post("tailor")]: () => answer });
    await user.click(button("Tailor resume"));
    await user.click(screen.getAllByRole("link", { name: "Jobs" })[0] as HTMLElement);
    await heading("Jobs");
    give(detail("ready_for_review"));
    await user.click(await screen.findByRole("link", { name: "Open Staff Data Engineer" }));
    expect(address()).toBe("/hunter/jobs/job-4");
    // What came back is what the page has.
    expect(await next().findByRole("button", { name: "Approve" })).toBeVisible();
  });
});

describe("a posting that could not be read", () => {
  const shut = (patch: Partial<JobDetail> = {}) =>
    detail("needs_input", { package: null, ...patch }, { block_reason: "jd_text_required", rewrite_level: null });
  const TEXT = "We are looking for somebody who builds pipelines that never sleep.";
  const field = () => next().getByRole("textbox", { name: "Job description" });

  it("takes the pasted description, and keeps it while the reader looks elsewhere", async () => {
    const { user, to } = await openJob(shut(), { [post("tailor")]: detail("ready_for_review") });
    await user.type(field(), "Too short");
    await user.click(button("Tailor resume"));
    expect(field()).toHaveFocus();
    expect(field()).toHaveAccessibleDescription(/Paste at least 50 characters/);
    expect(to(post("tailor"))).toEqual([]);

    await user.clear(field());
    await user.click(field());
    await user.paste(`  ${TEXT}\n`);
    await user.click(screen.getAllByRole("link", { name: "Jobs" })[0] as HTMLElement);
    await heading("Jobs");
    window.history.back();
    await waitFor(() => expect(field()).toHaveValue(`  ${TEXT}\n`));
    await user.click(button("Tailor resume"));
    expect(await screen.findByText(/^The tailored resume/)).toBeVisible();
    expect(bodies(to(post("tailor")))).toEqual([{ jd_text: TEXT, version: shut().application.version }]);
  });

  it("asks the site again", async () => {
    const { user, routes } = await openJob(shut(), {
      [post("fetch-jd")]: { status: "blocked", message: "The site wants a log-in." },
    });
    // Not from LinkedIn, so that is not offered.
    expect(next().queryByRole("button", { name: /LinkedIn/ })).toBeNull();
    await user.click(button("Try the site again"));
    expect(await next().findByText("The site wants a log-in.")).toBeVisible();

    routes[post("fetch-jd")] = () => {
      routes[JOB] = detail("queued", { package: null });
      return { status: "ok", message: null };
    };
    await user.click(button("Try the site again"));
    expect(await screen.findByText("Job description fetched.")).toBeVisible();
    await waitFor(() => expect(next().queryByRole("textbox", { name: "Job description" })).toBeNull());
  });

  it("fills in one from LinkedIn", async () => {
    const linkedIn = shut({ posting: posting({ target: "linkedin" }) });
    const { user, routes, to } = await openJob(linkedIn, {
      "POST /hunter/enrich": { processed: 1, enriched: 0, blocked: 1, message: "" },
    });
    await user.click(button("Fill in from LinkedIn"));
    expect(await next().findByText(/^LinkedIn did not give the description/)).toBeVisible();
    routes["POST /hunter/enrich"] = { processed: 1, enriched: 1, blocked: 0, message: "" };
    await user.click(button("Fill in from LinkedIn"));
    expect(await screen.findByText("Job details fetched from LinkedIn.")).toBeVisible();
    expect(bodies(to("POST /hunter/enrich"))).toEqual(Array(2).fill({ application_id: "job-4" }));
  });
});

describe("the resume", () => {
  it("shows what changed under the part it is in, and folds what did not", async () => {
    await openJob(detail("ready_for_review"));
    const resume = within(panel("Resume for this job"));
    const senior = within(resume.getAllByRole("region", { name: "Senior Engineer · Northwind" })[0] as HTMLElement);
    expect(senior.getByText("Built a streaming pipeline on Kafka that feeds 40 dashboards.").tagName).toBe("INS");
    expect(senior.getByText("Built a data pipeline that feeds 40 dashboards.").tagName).toBe("DEL");
    expect(senior.getByText("New technology: Kafka")).toBeVisible();
    expect(resume.getByText("Maintained the internal wiki.").tagName).toBe("DEL");
    expect(resume.getByText(/Covers 3 of 4 job requirements you have \(75%\)/)).toBeVisible();
    expect(resume.getByText("Every change traces to your resume")).toBeVisible();
    expect(resume.getByText("Show unchanged (2)")).toBeVisible();
    expect(resume.getByText("Led a team of four engineers.")).not.toBeVisible();
  });

  it("is downloaded in either format, under the name the server gives it", async () => {
    const names: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });
    const headers = { "Content-Disposition": 'attachment; filename="Sam.docx"' };
    const { user, to } = await openJob(detail("ready_for_review"), {
      "GET /hunter/documents/copy-1/file?format=docx": () => new Response("file", { headers }),
      "GET /hunter/documents/copy-1/file?format=pdf": () => new Response("file"),
    });
    await user.click(screen.getByRole("button", { name: "Download the resume (Word)" }));
    expect(await screen.findByText("Downloaded Sam.docx.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Download the resume (PDF)" }));
    expect(await screen.findByText("Downloaded Sam-Example-Tailspin-Energy.pdf.")).toBeVisible();
    expect(names).toEqual(["Sam.docx", "Sam-Example-Tailspin-Energy.pdf"]);
    expect(to("GET /hunter/documents/copy-1/file?format=pdf")).toHaveLength(1);
  });

  it("gets another headline, and with it another package to approve", async () => {
    const other = "b".repeat(64);
    const withClaims = detail("ready_for_review", { package: tailored({ unverified_claims: CLAIMS }) });
    const { user, routes, to } = await openJob(withClaims, {
      "PATCH /hunter/documents/copy-1/target-title": () => {
        routes[JOB] = detail("ready_for_review", {
          package: tailored({ target_title: "Principal Engineer", package_sha256: other, unverified_claims: CLAIMS }),
        });
        return { id: "copy-1" };
      },
      [post("approve")]: detail("awaiting_submission"),
    });
    await user.click(screen.getByRole("button", { name: "I've read them all: confirm all" }));
    await user.click(await screen.findByRole("button", { name: "Edit headline" }));
    const field = screen.getByRole("textbox", { name: "Target headline" });
    expect(field).toHaveFocus();
    await user.clear(field);
    await user.keyboard("{Enter}");
    expect(field).toHaveAccessibleDescription("Enter a headline.");
    await user.type(field, "  Principal Engineer {Enter}");
    expect(await screen.findByText("Target headline updated.")).toBeVisible();
    expect(bodies(to("PATCH /hunter/documents/copy-1/target-title"))).toEqual([{ target_title: "Principal Engineer" }]);
    await waitFor(() => expect(screen.getByRole("button", { name: "Edit headline" })).toHaveFocus());

    // The change is the user's own, and the claims are as they were.
    expect(next().queryByText(/^This package changed/)).toBeNull();
    await user.click(button("Approve"));
    await waitFor(() => expect(bodies(to(post("approve")))).toMatchObject([{ package_sha256: other }]));
  });

  it("keeps its headline when the edit is given up, or the copy is final", async () => {
    const { user, to } = await openJob(detail("ready_for_review"));
    await user.click(await screen.findByRole("button", { name: "Edit headline" }));
    await user.type(screen.getByRole("textbox", { name: "Target headline" }), "Other{Escape}");
    await waitFor(() => expect(screen.getByRole("button", { name: "Edit headline" })).toHaveFocus());
    expect(to("PATCH /hunter/documents/copy-1/target-title")).toEqual([]);
  });

  it("has no headline to edit while it is being tailored again", async () => {
    const answer = later();
    const { user } = await openJob(detail("ready_for_review"), { [post("tailor")]: () => answer.answer });
    await screen.findByRole("button", { name: "Edit headline" });
    await user.click(next().getByText("Tailor it again"));
    await user.click(await next().findByRole("button", { name: /^Tailor/ }));
    expect(screen.queryByRole("button", { name: "Edit headline" })).toBeNull();
    answer.give(detail("ready_for_review"));
    expect(await screen.findByRole("button", { name: "Edit headline" })).toBeVisible();
  });

  it("has no headline to edit once it is final", async () => {
    const final = resumeFile({ id: "copy-1", kind: "tailored_resume", state: "approved" });
    await openJob(detail("submitted"), { "GET /hunter/documents": { items: [final] } });
    await settle();
    expect(screen.getByText("Target headline:", { exact: false })).toBeVisible();
    expect(screen.queryByRole("button", { name: "Edit headline" })).toBeNull();
  });
});

describe("the answers", () => {
  it("shows a private one only when it is asked for", async () => {
    const { user, to } = await openJob(detail("ready_for_review", {}, { company_key: "tailspin" }), {
      "GET /hunter/answers": { items: [savedAnswer({ scope: "company:contoso", value: "Other" }), savedAnswer()] },
    });
    const answers = within(panel(/^Planned answers/));
    expect(answers.getByText("You answer this on the form")).toBeVisible();
    expect(answers.getByText("Declined to answer")).toBeVisible();
    expect(answers.getByText("Private")).toBeVisible();
    expect(to("GET /hunter/answers")).toEqual([]);

    await user.click(answers.getByRole("button", { name: "Show answer: Gender" }));
    expect(await answers.findByText("Rather not say")).toBeVisible();
    await user.click(answers.getByRole("button", { name: "Hide answer: Gender" }));
    expect(answers.queryByText("Rather not say")).toBeNull();
    // Nothing of it is left behind: the next look asks again.
    await user.click(answers.getByRole("button", { name: "Show answer: Gender" }));
    await answers.findByText("Rather not say");
    expect(to("GET /hunter/answers")).toHaveLength(2);
  });

  it("says that a private one is declined, unless it is there to be sent", async () => {
    const { user } = await openJob(detail("ready_for_review"), {
      "GET /hunter/answers": { items: [savedAnswer({ answer_mode: "ask", value: "Woman" })] },
    });
    const answers = within(panel(/^Planned answers/));
    expect(answers.getAllByText("Declined to answer")).toHaveLength(1);
    await user.click(answers.getByRole("button", { name: "Show answer: Gender" }));
    await waitFor(() => expect(answers.getAllByText("Declined to answer")).toHaveLength(2));
    expect(answers.queryByText("Woman")).toBeNull();
  });

  it("shows the private one that is for this employer", async () => {
    const { user } = await openJob(detail("ready_for_review", {}, { company_key: "tailspin" }), {
      "GET /hunter/answers": { items: [savedAnswer(), savedAnswer({ scope: "company:tailspin", value: "Woman" })] },
    });
    await user.click(screen.getByRole("button", { name: "Show answer: Gender" }));
    expect(await screen.findByText("Woman")).toBeVisible();
    expect(screen.queryByText("Rather not say")).toBeNull();
  });
});

describe("outreach", () => {
  it("drafts, copies and opens a mail, and sends nothing", async () => {
    const { user, to } = await openJob(detail("submitted"), { [post("outreach")]: outreach() });
    const texts = within(panel("Outreach"));
    await user.click(texts.getByRole("button", { name: "Draft outreach" }));
    expect(await texts.findByText("84 of 400 characters")).toBeVisible();
    expect(to(post("outreach"))).toHaveLength(1);
    await user.click(texts.getByRole("button", { name: "Copy message" }));
    expect(await screen.findByText("LinkedIn message copied.")).toBeVisible();
    expect(await navigator.clipboard.readText()).toBe(outreach().linkedin_dm.text);

    const mail = new URL(texts.getByRole("link", { name: "Open in your mail app" }).getAttribute("href") as string);
    expect([mail.protocol, mail.pathname]).toEqual(["mailto:", ""]);
    // An ampersand in the text does not start another field.
    expect(Object.fromEntries(mail.searchParams)).toEqual({
      subject: outreach().cold_email.subject,
      body: outreach().cold_email.body,
    });
  });

  it("says why there are none", async () => {
    const { user } = await openJob(detail("submitted"), {
      [post("outreach")]: status(503, "Drafting is not available right now."),
    });
    await user.click(screen.getByRole("button", { name: "Draft outreach" }));
    expect(await screen.findByText("Drafting is not available right now.")).toBeVisible();
  });
});

describe("what happened", () => {
  it("lists it, the latest first, and what Autonomous mode sent without a tick", async () => {
    const claim = { id: "c", text: "Led a team of 12.", reason: "new_number" };
    await openJob(
      detail("submitted", {
        events: [
          event({ event_type: "created", actor: "user", created_at: daysAgo(9) }),
          event({ event_type: "auto_approved", details: { autonomous: true, unconfirmed_claims: [claim] } }),
          event({ from_status: "submitting", to_status: "submitted", actor: "worker", created_at: daysAgo(1) }),
        ],
      }),
    );
    expect(within(panel("Sent with 1 unconfirmed claim")).getByText("Led a team of 12.")).toBeVisible();
    const lines = [...document.querySelectorAll("details ol li")].map(({ textContent }) => textContent);
    expect(lines.at(0)).toMatch(/Submitting → Submitted by Hunter's browser$/);
    expect(lines.at(-1)).toMatch(/by you$/);
  });
});
