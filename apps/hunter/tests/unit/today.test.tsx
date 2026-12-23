import { within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { applications, daysAgo, followUp, job, manyJobs, setup, suggestion } from "../stand-in";
import { act, address, heading, open, screen, settle, status, waitFor } from "./page";

const panel = (name: string | RegExp) => screen.findByRole("region", { name });
const rows = (region: HTMLElement) => within(region).getAllByRole("listitem");

describe("your next steps", () => {
  it("puts the most urgent first, each with its reason", async () => {
    await open("/", {
      "GET /hunter/applications": applications([
        job({ title: "Queued", status: "queued" }),
        job({ title: "Sent", status: "submitted" }),
        job({ title: "Blocked", status: "needs_input", block_reason: "jd_text_required" }),
        job({ title: "Unsure", status: "submit_uncertain" }),
        job({ title: "To read", status: "ready_for_review" }),
      ]),
    });
    expect(await heading("4 things need you")).toBeVisible();
    const steps = await panel(/Your next steps/);
    expect(
      within(steps)
        .getAllByRole("link")
        .map(({ textContent }) => textContent),
    ).toEqual(["Unsure · Northwind", "Blocked · Northwind", "To read · Northwind", "Queued · Northwind"]);
    expect(within(steps).getByText("Paste the job description")).toBeVisible();
    expect(within(steps).getByText("Review the resume changes and approve them.")).toBeVisible();
  });

  it("shows ten at a time", async () => {
    const { user } = await open("/", {
      "GET /hunter/applications": applications(Array.from({ length: 12 }, (_, at) => job({ title: `Job ${at + 1}` }))),
    });
    await heading("12 things need you");
    const steps = await panel(/Your next steps/);
    expect(rows(steps)).toHaveLength(10);
    await user.click(within(steps).getByRole("button", { name: "Next jobs that need you" }));
    expect(rows(steps)).toHaveLength(2);
    expect(within(steps).getByText("11–12 of 12")).toBeVisible();
  });

  it("fills in details from LinkedIn, and passes on that it is throttling", async () => {
    const message = "LinkedIn is throttling. Try again later.";
    const { user, to } = await open("/", {
      "GET /hunter/applications": applications([job({ status: "needs_input" })]),
      "POST /hunter/enrich": { processed: 1, enriched: 0, failed: 1, message, throttled: true },
    });
    await user.click(await screen.findByRole("button", { name: "Auto-fill details" }));
    expect(await screen.findByText(message)).toBeVisible();
    expect(to("POST /hunter/enrich")).toHaveLength(1);
    expect(to("GET /hunter/applications")).toHaveLength(2);
  });

  it("does not offer that where nothing needs input", async () => {
    await open("/", { "GET /hunter/applications": applications([job({ status: "queued" })]) });
    await panel(/Your next steps/);
    expect(screen.queryByRole("button", { name: "Auto-fill details" })).toBeNull();
  });
});

describe("where the jobs are", () => {
  it("leads from a figure to the jobs behind it", async () => {
    const { user } = await open("/", { "GET /hunter/applications": applications(manyJobs()) });
    const overview = await panel("Where your jobs are");
    await user.click(within(overview).getByRole("link", { name: "6 with employers" }));
    await heading("Jobs");
    expect(address()).toBe("/hunter/jobs");
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveValue("group:employer");
    expect(screen.getByText(/^Showing 6 of 18 jobs/)).toBeVisible();
  });

  it("counts a column as the list then does, skipped ones among the closed", async () => {
    const { user } = await open("/", { "GET /hunter/applications": applications(manyJobs()) });
    const overview = await panel("Where your jobs are");
    await user.click(within(overview).getByRole("link", { name: "3 Closed" }));
    expect(await screen.findByText(/^Showing 3 of 18 jobs/)).toBeVisible();
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveDisplayValue("Column: Closed");
  });
});

describe("suggestions from mail", () => {
  const answers = {
    "GET /hunter/suggestions": { items: [suggestion(), suggestion({ id: "s2", title: "Second", company: null })] },
  };

  it("say what would change and how sure that is, and take a yes", async () => {
    const { user, to, routes } = await open("/", { ...answers, "POST /hunter/suggestions/suggestion-1/approve": {} });
    const mail = await panel(/From your mail/);
    expect(within(mail).getAllByText("Submitted → Interviewing · 92% sure")).toHaveLength(2);
    routes["GET /hunter/suggestions"] = { items: [suggestion({ id: "s2", title: "Second", company: null })] };
    await user.click(within(mail).getByRole("button", { name: "Mark Platform Engineer · Fabrikam as Interviewing" }));
    expect(await screen.findByText("Marked Platform Engineer · Fabrikam as Interviewing.")).toBeVisible();
    expect(to("POST /hunter/suggestions/suggestion-1/approve")).toHaveLength(1);
    // The row is gone. Its place in the list keeps the focus.
    await waitFor(() => expect(screen.getByRole("button", { name: "Mark Second as Interviewing" })).toHaveFocus());
  });

  it.each([
    ["rejected", "Mark Platform Engineer · Fabrikam as rejected?", "Mark as rejected"],
    ["withdrawn", "Mark Platform Engineer · Fabrikam as withdrawn?", "Mark as withdrawn"],
    ["submitted", "Mark as applied?", "Mark as applied"],
  ])("ask before %s, and send nothing on Cancel", async (to_state, title, confirm) => {
    const { user, to } = await open("/", {
      "GET /hunter/suggestions": { items: [suggestion({ to_state })] },
      "POST /hunter/suggestions/suggestion-1/approve": {},
    });
    const button = await screen.findByRole("button", { name: /^Mark Platform Engineer/ });
    await user.click(button);
    const question = screen.getByRole("alertdialog", { name: title });
    expect(within(question).getByRole("button", { name: "Cancel" })).toHaveFocus();
    await user.click(within(question).getByRole("button", { name: "Cancel" }));
    expect(button).toHaveFocus();
    expect(to("POST /hunter/suggestions/suggestion-1/approve")).toEqual([]);

    await user.click(button);
    await user.click(screen.getByRole("button", { name: confirm }));
    await waitFor(() => expect(to("POST /hunter/suggestions/suggestion-1/approve")).toHaveLength(1));
  });

  it("can be dismissed", async () => {
    const { user, to } = await open("/", { ...answers, "POST /hunter/suggestions/s2/decline": {} });
    await user.click(await screen.findByRole("button", { name: "Dismiss the suggestion for Second" }));
    expect(await screen.findByText("Suggestion dismissed.")).toBeVisible();
    expect(to("POST /hunter/suggestions/s2/decline")).toHaveLength(1);
  });

  it("load again when one was decided elsewhere", async () => {
    const { user, routes } = await open("/", {
      ...answers,
      "POST /hunter/suggestions/suggestion-1/approve": status(409, "suggestion_decided"),
    });
    const button = await screen.findByRole("button", { name: /^Mark Platform Engineer/ });
    routes["GET /hunter/suggestions"] = { items: [] };
    await user.click(button);
    expect(await screen.findByText(/^This suggestion was already decided\./)).toBeVisible();
    await waitFor(() => expect(screen.queryByRole("region", { name: /From your mail/ })).toBeNull());
  });
});

describe("follow-ups", () => {
  const answers = {
    "GET /hunter/follow-ups": { items: [followUp({ submitted_at: daysAgo(12), follow_up_count: 1 })] },
  };

  it("show the draft, to send from the user's own mail", async () => {
    const { user } = await open("/", answers);
    expect(await screen.findByText(/^Applied .*2026 · 1 follow-up sent$/)).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Draft a follow-up for Analytics Engineer · Contoso" }));
    const dialog = screen.getByRole("dialog", { name: "Follow-up draft" });
    expect(within(dialog).getByRole("link", { name: "Open in your mail app" }).getAttribute("href")).toMatch(
      /^mailto:/,
    );
    expect(within(dialog).getByText(/Hunter sends nothing/)).toBeVisible();
    await user.click(within(dialog).getByRole("button", { name: "Copy" }));
    expect(await navigator.clipboard.readText()).toMatch(/^Subject: Following up on .*\n\nHello,/);
  });

  it("have no link that is not to a mail", async () => {
    const draft = { subject: "S", body: "B", mailto: "https://elsewhere.example" };
    const { user } = await open("/", { "GET /hunter/follow-ups": { items: [followUp({ draft })] } });
    await user.click(await screen.findByRole("button", { name: /^Draft a follow-up/ }));
    expect(within(screen.getByRole("dialog")).queryByRole("link")).toBeNull();
  });

  it.each([
    ["Mark as sent", "sent", "Marked as sent."],
    ["Dismiss", "dismiss", "Follow-up dismissed."],
  ])("are done with after %s", async (button, verb, said) => {
    const { user, routes, to } = await open("/", { ...answers, [`POST /hunter/follow-ups/job-8/${verb}`]: {} });
    await user.click(await screen.findByRole("button", { name: /^Draft a follow-up/ }));
    routes["GET /hunter/follow-ups"] = { items: [] };
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: button }));
    expect(await screen.findByText(said)).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(to(`POST /hunter/follow-ups/job-8/${verb}`)).toHaveLength(1);
    expect(screen.queryByRole("region", { name: /Follow-ups/ })).toBeNull();
    // The list went with its last row.
    await waitFor(() => expect(screen.getByRole("heading", { level: 1 })).toHaveFocus());
  });
});

describe("getting set up", () => {
  it("says what is there and what is missing, and where to do it", async () => {
    await open("/", {
      "GET /hunter/setup": setup({
        active_resume: null,
        resumes: 0,
        profile_ready: false,
        profile_missing: ["phone_e164", "country"],
        applications: 0,
      }),
    });
    const list = await panel("Get set up");
    expect(within(list).getByText("0 of 5 done")).toBeVisible();
    expect(within(list).getByText("Upload your resume.")).toBeVisible();
    expect(within(list).getByText("Missing: phone, country.")).toBeVisible();
    expect(within(list).getByText("9 of 12 answered")).toBeVisible();
    expect(
      within(list)
        .getAllByRole("link")
        .map((link) => link.getAttribute("href")),
    ).toEqual(["/hunter/resumes", "/hunter/profile", "/hunter/answers", "/hunter/email"]);
  });

  it.each([
    ["it is complete", setup({ complete: true })],
    ["it cannot be loaded", status(500)],
  ])("is not there when %s", async (_, answer) => {
    await open("/", { "GET /hunter/setup": answer });
    await heading("Nothing needs you right now");
    await act(settle);
    expect(screen.queryByRole("region", { name: "Get set up" })).toBeNull();
  });
});

describe("a part that fails", () => {
  it("says so in its place and leaves the others", async () => {
    const { user, routes } = await open("/", {
      "GET /hunter/applications": applications([job({ title: "Data Engineer", status: "queued" })]),
      "GET /hunter/suggestions": status(500),
      "GET /hunter/follow-ups": { items: [followUp()] },
    });
    const mail = await panel("From your mail");
    expect(within(mail).getByRole("alert")).toHaveTextContent("Suggestions from mail could not be loaded.");
    expect(screen.getByRole("link", { name: /Data Engineer/ })).toBeVisible();
    expect(screen.getByRole("region", { name: /Follow-ups due/ })).toBeVisible();

    routes["GET /hunter/suggestions"] = { items: [suggestion()] };
    await user.click(within(mail).getByRole("button", { name: "Try again" }));
    expect(await screen.findByText("Platform Engineer · Fabrikam")).toBeVisible();
  });

  it("says that the jobs could not be loaded, next to the rest", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    await open("/", { "GET /hunter/applications": status(429), "GET /hunter/follow-ups": { items: [followUp()] } });
    expect(await screen.findByText("Too many requests. Wait a moment and try again.")).toBeVisible();
    expect(screen.getByRole("heading", { level: 1, name: "Today" })).toBeVisible();
    expect(await panel(/Follow-ups due/)).toBeVisible();
  });
});
