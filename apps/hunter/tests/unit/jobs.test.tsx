import { within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { Application } from "@/api/types";
import { applications, job, manyJobs } from "../stand-in";
import { heading, open, screen, settle, status, waitFor } from "./page";
import { onPhone } from "./setup";

const list = (jobs: Application[], counts?: Record<string, number>) => ({
  "GET /hunter/applications": applications(jobs, counts),
});
const group = (name: RegExp) => screen.findByRole("region", { name });
/** The roles in a part of the page, from the top. */
const roles = (region: HTMLElement) => [...region.querySelectorAll("[data-job]")].map(({ textContent }) => textContent);
const moved = (application: Application, allowed_actions = ["undo"]) => ({ application, allowed_actions });

describe("the list", () => {
  it("has the open jobs in a table, what needs the user first, and the closed ones folded", async () => {
    const { user } = await open("/jobs", list(manyJobs()));
    const openJobs = await group(/^Open 15/);
    expect(within(openJobs).getByRole("table", { name: "Open jobs" })).toBeVisible();
    expect(roles(openJobs).slice(0, 3)).toEqual([
      "Data Platform Engineer",
      "Analytics Engineer",
      "Staff Data Engineer",
    ]);
    expect(within(openJobs).getAllByText("No reply")).toHaveLength(1);

    const closed = await group(/^Closed 1/);
    expect(roles(closed)).toEqual([]);
    await user.click(within(closed).getByRole("button", { name: /Closed/ }));
    expect(roles(closed)).toEqual(["ETL Developer"]);
    // Skipped ones are not even counted until they are asked for.
    await user.click(screen.getByRole("button", { name: "Show skipped 2" }));
    expect(await group(/^Closed 3/)).toBeVisible();
  });

  it("sorts by a column: its way, the other way, and back", async () => {
    const { user } = await open("/jobs", list(manyJobs()));
    const jobs = await group(/^Open/);
    const head = within(jobs).getByRole("columnheader", { name: "Fit" });
    const button = within(head).getByRole("button");
    await user.click(button);
    expect(head).toHaveAttribute("aria-sort", "descending");
    expect(roles(jobs)[0]).toBe("Senior Data Engineer, Remote");
    // The same button turns it round, so it keeps the focus.
    expect(button).toHaveFocus();
    await user.keyboard("{Enter}");
    expect(roles(jobs)[0]).toBe("Business Intelligence Engineer");
    await user.keyboard("{Enter}");
    expect(screen.getByRole("columnheader", { name: "Status" })).toHaveAttribute("aria-sort", "ascending");
  });

  it("shows 25 at a time", async () => {
    const { user } = await open("/jobs", list(Array.from({ length: 30 }, (_, at) => job({ title: `Job ${at + 1}` }))));
    const jobs = await group(/^Open 30/);
    expect(roles(jobs)).toHaveLength(25);
    await user.click(within(jobs).getByRole("button", { name: "Next jobs" }));
    expect(roles(jobs)).toEqual(["Job 26", "Job 27", "Job 28", "Job 29", "Job 30"]);
    expect(within(jobs).getByRole("button", { name: "Next jobs" })).toHaveAttribute("aria-disabled", "true");
    // Another order starts at its first page.
    await user.click(within(jobs).getByRole("button", { name: "Role" }));
    expect(roles(jobs)).toHaveLength(25);
  });

  it("says when the server has more jobs than it sends", async () => {
    await open("/jobs", list([job(), job()], { queued: 512 }));
    expect(
      await screen.findByText("These are the 2 most recently updated of 512 jobs. Downloads include every job."),
    ).toBeVisible();
  });

  it("goes from job to job with J and K, but not from a field", async () => {
    const { user } = await open("/jobs", list([job({ title: "One" }), job({ title: "Two" }), job({ title: "Three" })]));
    const link = (name: string) => screen.getByRole("link", { name });
    await group(/^Open/);
    link("One").focus();
    await user.keyboard("j");
    expect(link("Two")).toHaveFocus();
    await user.keyboard("jj");
    expect(link("One")).toHaveFocus();
    await user.keyboard("k");
    expect(link("Three")).toHaveFocus();
    await user.type(screen.getByRole("searchbox"), "jk");
    expect(screen.getByRole("searchbox")).toHaveFocus();
    expect(screen.getByRole("searchbox")).toHaveValue("jk");
  });

  it("is rows with a choice of order on a phone, and its filters unfold", async () => {
    onPhone();
    const { user } = await open("/jobs", list(manyJobs()));
    const jobs = await group(/^Open 15/);
    expect(within(jobs).queryByRole("table")).toBeNull();
    await user.selectOptions(screen.getByRole("combobox", { name: "Sort the jobs" }), "Best fit first");
    expect(roles(await group(/^Open/))[0]).toBe("Senior Data Engineer, Remote");

    expect(screen.queryByRole("combobox", { name: "Status" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "Filters" }));
    await user.click(screen.getByRole("button", { name: "Needs you 7" }));
    expect(screen.getByRole("button", { name: "Filters (1)" })).toHaveAttribute("aria-expanded", "true");
    expect(await group(/^Open 7/)).toBeVisible();
  });
});

describe("the filters", () => {
  it("narrow the list as they are set, say how much is left, and send nothing", async () => {
    const { user, sent } = await open("/jobs", list(manyJobs()));
    await group(/^Open/);
    const before = sent.length;
    await user.type(screen.getByRole("searchbox", { name: "Search" }), "analytics");
    expect(roles(await group(/^Open 2/))).toEqual(["Analytics Engineer", "Senior Analytics Engineer"]);
    expect(screen.getByText("Showing 2 of 18 jobs. Downloads include every job.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Needs you 7" }));
    expect(screen.getByRole("button", { name: "Needs you 7" })).toHaveAttribute("aria-pressed", "true");
    expect(roles(await group(/^Open 1/))).toEqual(["Analytics Engineer"]);

    await user.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(await group(/^Open 15/)).toBeVisible();
    expect(screen.getByRole("searchbox")).toHaveFocus();
    expect(sent).toHaveLength(before);
  });

  it("offers the other eight behind a button that counts them", async () => {
    const { user } = await open("/jobs", list(manyJobs()));
    await group(/^Open/);
    expect(screen.queryByRole("combobox", { name: "Job site" })).toBeNull();
    await user.click(screen.getByRole("button", { name: "More filters" }));
    await user.selectOptions(screen.getByRole("combobox", { name: "Job site" }), "Lever");
    await user.selectOptions(screen.getByRole("combobox", { name: "Fit score" }), "70 and up");
    expect(screen.getByRole("button", { name: "More filters (2)" })).toHaveAttribute("aria-expanded", "true");
    expect(roles(await group(/^Open 2/))).toEqual(["Data Platform Engineer", "Data Engineering Lead"]);
    // Nothing here was matched to an employer, so there is nothing to choose.
    expect(screen.queryByRole("combobox", { name: "Employer match" })).toBeNull();
  });

  it("are still set after a look at another page", async () => {
    const { user } = await open("/jobs", list(manyJobs()));
    await user.type(await screen.findByRole("searchbox"), "contoso");
    await user.click(screen.getAllByRole("link", { name: /^Today/ })[0] as HTMLElement);
    await heading("7 things need you");
    await user.click(screen.getAllByRole("link", { name: "Jobs" })[0] as HTMLElement);
    expect(await screen.findByRole("searchbox")).toHaveValue("contoso");
  });

  it("unfold the closed jobs when those are all that is left, and say when nothing is", async () => {
    const { user } = await open("/jobs", list(manyJobs()));
    await user.type(await screen.findByRole("searchbox"), "ETL");
    expect(roles(await group(/^Closed 1/))).toEqual(["ETL Developer"]);
    await user.type(screen.getByRole("searchbox"), " nothing");
    expect(screen.getByText("No jobs match these filters")).toBeVisible();
  });

  it("say where the jobs are when all of them are skipped", async () => {
    await open("/jobs", list([job({ status: "skipped" })]));
    expect(await screen.findByText("Only skipped jobs here")).toBeVisible();
  });

  it("are not there without a job, and the way to add one is", async () => {
    await open("/jobs", list([]));
    expect(await screen.findByRole("heading", { name: "No jobs yet" })).toBeVisible();
    expect(screen.queryByRole("search")).toBeNull();
    expect(screen.getByLabelText("Link to a job posting")).toBeVisible();
  });
});

describe("Skip and Reopen", () => {
  const [one, two, three] = ["One", "Two", "Three"].map((title) => job({ id: title, title, version: 4 })) as [
    Application,
    Application,
    Application,
  ];
  const skipped = { ...two, status: "skipped", version: 5, allowed_moves: ["queued"] };

  it("skips at one press, keeps the place, and can be undone", async () => {
    const { user, to, routes } = await open("/jobs", {
      ...list([one, two, three]),
      "POST /hunter/applications/Two/move": moved(skipped),
      "POST /hunter/applications/Two/undo": moved({ ...two, version: 6 }, []),
    });
    await group(/^Open 3/);
    routes["GET /hunter/applications"] = applications([one, skipped, three]);
    await user.click(screen.getByRole("button", { name: "Skip Two" }));
    expect(await screen.findByText("Skipped Two.")).toBeVisible();
    expect(to("POST /hunter/applications/Two/move")[0]?.json).toEqual({ to: "skipped", version: 4 });
    expect(roles(await group(/^Open 2/))).toEqual(["One", "Three"]);
    // Where "Skip Two" was.
    expect(screen.getByRole("button", { name: "Skip Three" })).toHaveFocus();

    routes["GET /hunter/applications"] = applications([one, { ...two, version: 6 }, three]);
    await user.click(screen.getByRole("button", { name: "Undo: move Two back" }));
    expect(await screen.findByText("Move undone.")).toBeVisible();
    // The version of the job as the move left it.
    expect(to("POST /hunter/applications/Two/undo")[0]?.json).toEqual({ version: 5 });
    expect(await group(/^Open 3/)).toBeVisible();
    expect(screen.queryByRole("button", { name: /^Undo/ })).toBeNull();
  });

  it("takes the job before it when there is none after, and the heading when there is none at all", async () => {
    const { user, routes } = await open("/jobs", {
      ...list([one, two]),
      "POST /hunter/applications/Two/move": moved(skipped),
      "POST /hunter/applications/One/move": moved({ ...one, status: "skipped" }),
    });
    await group(/^Open 2/);
    routes["GET /hunter/applications"] = applications([one, skipped]);
    await user.click(screen.getByRole("button", { name: "Skip Two" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "Skip One" })).toHaveFocus());
    routes["GET /hunter/applications"] = applications([{ ...one, status: "skipped" }, skipped]);
    await user.click(screen.getByRole("button", { name: "Skip One" }));
    await screen.findByText("Only skipped jobs here");
    await waitFor(() => expect(screen.getByRole("heading", { level: 1, name: "Jobs" })).toHaveFocus());
  });

  it("reopens a skipped job", async () => {
    const { user, to } = await open("/jobs", {
      ...list([one, skipped]),
      "POST /hunter/applications/Two/move": moved({ ...two, version: 6 }),
    });
    await user.click(await screen.findByRole("button", { name: "Show skipped 1" }));
    await user.click(within(await group(/^Closed 1/)).getByRole("button", { name: /Closed/ }));
    await user.click(screen.getByRole("button", { name: "Reopen Two" }));
    expect(await screen.findByText("Reopened Two as Queued.")).toBeVisible();
    expect(to("POST /hunter/applications/Two/move")[0]?.json).toEqual({ to: "queued", version: 5 });
  });

  it("shows the job as it is now when it changed elsewhere", async () => {
    const { user, routes } = await open("/jobs", {
      ...list([one, two]),
      "POST /hunter/applications/Two/move": status(409, "version_conflict"),
    });
    await group(/^Open 2/);
    routes["GET /hunter/applications"] = applications([one, { ...two, status: "tailoring", allowed_moves: [] }]);
    await user.click(screen.getByRole("button", { name: "Skip Two" }));
    expect(await screen.findByText(/^This application changed since it was loaded/)).toBeVisible();
    await waitFor(() => expect(screen.queryByRole("button", { name: "Skip Two" })).toBeNull());
    expect(within(await group(/^Open/)).getByText("Tailoring")).toBeVisible();
  });

  it("keeps Undo for another try after a lost connection, and not when it is too late", async () => {
    let isDown = true;
    const { user } = await open("/jobs", {
      ...list([one, two]),
      "POST /hunter/applications/Two/move": moved(skipped),
      "POST /hunter/applications/Two/undo": () => {
        if (isDown) throw new TypeError("Failed to fetch");
        return status(409, "undo_unavailable");
      },
    });
    await user.click(await screen.findByRole("button", { name: "Skip Two" }));
    await user.click(await screen.findByRole("button", { name: /^Undo/ }));
    expect(await screen.findByText(/^Could not reach the API/)).toBeVisible();
    isDown = false;
    await user.click(screen.getByRole("button", { name: /^Undo/ }));
    await waitFor(() => expect(screen.queryByRole("button", { name: /^Undo/ })).toBeNull());
  });

  it("sends one request however often it is pressed", async () => {
    const { user, to } = await open("/jobs", {
      ...list([one]),
      "POST /hunter/applications/One/move": () => new Promise(() => {}),
    });
    const button = await screen.findByRole("button", { name: "Skip One" });
    await user.dblClick(button);
    expect(button).toHaveAttribute("aria-busy", "true");
    expect(to("POST /hunter/applications/One/move")).toHaveLength(1);
  });
});

describe("Move to", () => {
  const sent = job({ id: "sent", title: "Sent", status: "submitted", version: 2 });
  const choose = async (user: Awaited<ReturnType<typeof open>>["user"], to: string) => {
    await user.click(await screen.findByRole("button", { name: "Move Sent" }));
    await user.click(await screen.findByRole("menuitem", { name: to }));
  };

  it("offers what the server allows, and moves without a question where nothing is lost", async () => {
    const { user, to } = await open("/jobs", {
      ...list([sent]),
      "POST /hunter/applications/sent/move": moved({ ...sent, status: "interviewing", version: 3 }, []),
    });
    await user.click(await screen.findByRole("button", { name: "Move Sent" }));
    expect((await screen.findAllByRole("menuitem")).map(({ textContent }) => textContent)).toEqual([
      "Responded",
      "Interviewing",
      "Offer",
      "Rejected",
      "Withdrawn",
      "Ready to apply",
    ]);
    await user.click(screen.getByRole("menuitem", { name: "Interviewing" }));
    expect(await screen.findByText("Moved Sent to Interviewing.")).toBeVisible();
    expect(to("POST /hunter/applications/sent/move")[0]?.json).toEqual({ to: "interviewing", version: 2 });
    expect(screen.queryByRole("button", { name: /^Undo/ })).toBeNull();
  });

  it.each([
    ["Rejected", "Move to Rejected?", "This closes the application. It moves to Closed."],
    ["Withdrawn", "Move to Withdrawn?", "This closes the application. It moves to Closed."],
    ["Ready to apply", "Move back to Applying?", /removes the record that you applied/],
  ])("asks before %s", async (to, title, body) => {
    const { user, to: requests } = await open("/jobs", list([sent]));
    await choose(user, to);
    const question = await screen.findByRole("alertdialog", { name: title });
    expect(within(question).getByText(body)).toBeVisible();
    await user.click(within(question).getByRole("button", { name: "Cancel" }));
    await settle();
    expect(requests("POST /hunter/applications/sent/move")).toEqual([]);
  });

  it("offers nothing for a job the server lets nobody move", async () => {
    await open("/jobs", list([job({ title: "Busy", status: "tailoring" })]));
    await screen.findByRole("link", { name: "Busy" });
    expect(screen.queryByRole("button", { name: /^(Move|Skip) Busy/ })).toBeNull();
    expect(screen.queryByRole("checkbox", { name: "Select Busy" })).toBeNull();
  });
});

describe("skipping many", () => {
  const jobs = Array.from({ length: 130 }, (_, at) =>
    job({ id: `j${at}`, title: `Job ${at}`, company: `Co ${at % 2}` }),
  );

  it("skips the ticked ones, a hundred at a time", async () => {
    const { user, to } = await open("/jobs", {
      ...list(jobs),
      "POST /hunter/applications/bulk-skip": ({ json }: { json: { application_ids: string[] } }) => ({
        skipped_ids: json.application_ids,
        count: json.application_ids.length,
      }),
    });
    for (let page = 0; page < 5; page += 1) {
      await user.click(await screen.findByRole("checkbox", { name: "Select all jobs on this page" }));
      if (page < 4) await user.click(screen.getByRole("button", { name: "Next jobs" }));
    }
    expect(screen.getByText("125 selected")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Skip 125 jobs" }));
    expect(await screen.findByText("Skipped 125 jobs.")).toBeVisible();
    const batches = to("POST /hunter/applications/bulk-skip").map(
      ({ json }) => (json as { application_ids: string[] }).application_ids.length,
    );
    expect(batches).toEqual([100, 25]);
    expect(screen.queryByText(/selected$/)).toBeNull();
  });

  it("leaves out what a filter has hidden since", async () => {
    const { user, to } = await open("/jobs", {
      ...list(jobs.slice(0, 4)),
      "POST /hunter/applications/bulk-skip": { skipped_ids: ["j0", "j2"], count: 2 },
    });
    await user.click(await screen.findByRole("checkbox", { name: "Select all jobs on this page" }));
    expect(screen.getByText("4 selected")).toBeVisible();
    await user.type(screen.getByRole("searchbox"), "Co 0");
    await user.click(screen.getByRole("button", { name: "Skip 2 jobs" }));
    await screen.findByText("Skipped 2 jobs.");
    expect(to("POST /hunter/applications/bulk-skip")[0]?.json).toEqual({ application_ids: ["j0", "j2"] });
  });

  it("shows that some are ticked, and lets go of them", async () => {
    const { user } = await open("/jobs", list(jobs.slice(0, 3)));
    await user.click(await screen.findByRole("checkbox", { name: "Select Job 1" }));
    expect(screen.getByRole("checkbox", { name: "Select all jobs on this page" })).toBePartiallyChecked();
    await user.click(screen.getByRole("button", { name: "Deselect all" }));
    expect(screen.getByRole("checkbox", { name: "Select Job 1" })).not.toBeChecked();
  });
});

describe("the board", () => {
  it("has eight columns, with the server's counts, and moves jobs too", async () => {
    const two = job({ id: "two", title: "Two", status: "interviewing" });
    const { user, to } = await open("/jobs", {
      ...list([job({ title: "One" }), two], { queued: 40, interviewing: 1, skipped: 3 }),
      "POST /hunter/applications/two/move": moved({ ...two, status: "offer" }),
    });
    await user.click(await screen.findByRole("button", { name: "Board" }));
    const board = screen.getByRole("region", { name: "Board" });
    // Skipped ones are hidden, and not in the count of Closed.
    expect(
      within(board)
        .getAllByRole("heading")
        .map(({ textContent }) => textContent),
    ).toEqual([
      "Discovered 0",
      "To prepare 40",
      "Ready for review 0",
      "Applying 0",
      "Applied 0",
      "Responded 1",
      "Offer 0",
      "Closed 0",
    ]);
    await user.click(within(board).getByRole("button", { name: "Move Two" }));
    await user.click(await screen.findByRole("menuitem", { name: "Offer" }));
    expect(await screen.findByText("Moved Two to Offer.")).toBeVisible();
    expect(to("POST /hunter/applications/two/move")).toHaveLength(1);
  });

  it("shows five in a column at a time", async () => {
    const { user } = await open("/jobs", list(Array.from({ length: 7 }, (_, at) => job({ title: `Job ${at}` }))));
    await user.click(await screen.findByRole("button", { name: "Board" }));
    const column = screen.getByRole("region", { name: /^To prepare/ });
    expect(roles(column)).toHaveLength(5);
    await user.click(within(column).getByRole("button", { name: "Next jobs in To prepare" }));
    expect(roles(column)).toEqual(["Job 5", "Job 6"]);
  });
});

describe("downloads", () => {
  const file = (headers: Record<string, string>) => new Response("a,b", { headers });
  const download = async (route: string, answer: unknown, format: string) => {
    const saved: string[] = [];
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      saved.push(this.download);
    });
    const page = await open("/jobs", { ...list([job()]), [route]: answer });
    await page.user.click(await screen.findByRole("button", { name: "Download" }));
    await page.user.click(await screen.findByRole("menuitem", { name: format }));
    return { ...page, saved };
  };

  it("are named by the server, and carry the session", async () => {
    const { saved, to } = await download(
      "GET /hunter/applications/export?format=csv",
      file({ "Content-Disposition": 'attachment; filename="hunter.csv"' }),
      "CSV",
    );
    expect(await screen.findByText("Downloaded hunter.csv.")).toBeVisible();
    expect(saved).toEqual(["hunter.csv"]);
    expect(to("GET /hunter/applications/export?format=csv")[0]?.token).toMatch(/^Bearer /);
  });

  it("say when the server cut them", async () => {
    await download(
      "GET /hunter/applications/export?format=xlsx",
      file({ "X-Hunter-Truncated": "true" }),
      "Excel (XLSX)",
    );
    expect(await screen.findByText(/Export cut at 5,000 rows\. Narrow it down to get the rest\.$/)).toBeVisible();
  });

  it("say why there is none", async () => {
    const { saved } = await download("GET /hunter/applications/export?format=csv", status(429, "export_limit"), "CSV");
    await waitFor(() => expect(screen.getByRole("status", { name: "Latest change" })).not.toBeEmptyDOMElement());
    expect(saved).toEqual([]);
  });

  it("are not saved for somebody who has left", async () => {
    let give: (file: Response) => void = () => {};
    const { saved } = await download(
      "GET /hunter/applications/export?format=csv",
      () => new Promise<Response>((resolve) => (give = resolve)),
      "CSV",
    );
    localStorage.clear();
    window.dispatchEvent(new StorageEvent("storage", { key: null }));
    await heading("Log in to use Hunter");
    give(file({}));
    await settle();
    expect(saved).toEqual([]);
  });
});
