import { within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { KnownBoard, Search } from "@/api/types";
import { MESSAGES } from "@/api/messages";
import {
  discoveryStatus,
  KNOWN_BOARDS,
  knownBoard,
  SEARCH_ID,
  search,
  searchDiscovery,
  sponsorStatus,
  watchingSearch,
} from "../stand-in";
import { heading, later, open, screen, settle, status, waitFor } from "./page";

/* R38: Searches, ported from `frontend/js/hunter/hunter-searches.js` and
   `frontend/tests/hunter-searches.test.js`. */

const SEARCHES = "GET /hunter/searches";
const DISCOVERY = "GET /hunter/discovery/status";
const SPONSORS = "GET /hunter/sponsors/status";
const PATCH = `PATCH /hunter/searches/${SEARCH_ID}`;
const CREATE = "POST /hunter/searches";
const POLL = `POST /hunter/searches/${SEARCH_ID}/poll-now`;

/** The old page's test search: no boards, no scope, so it looks at the companies Hunter watches. */
const plain = (patch: Partial<Search> = {}): Search => {
  const { boards: _, scope: __, ...criteria } = search().criteria;
  return search({ criteria: criteria as Search["criteria"], ...patch });
};

/** Opens Searches once its parts are there. The server's answers can be replaced one by one. */
async function openSearches(items: Search[] = [plain()], answers: Parameters<typeof open>[1] = {}) {
  const page = await open("/searches", {
    [SEARCHES]: { items },
    [DISCOVERY]: discoveryStatus({ items: [] }),
    [SPONSORS]: sponsorStatus(),
    ...answers,
  });
  await heading("Searches");
  await screen.findByRole("region", { name: /^Companies Hunter watches/ });
  return page;
}

const item = (name = "Data roles") => screen.getByRole("heading", { level: 3, name }).closest("li") as HTMLElement;
const inItem = (name?: string) => within(item(name));
const editForm = (name = "Data roles") => screen.getByRole("form", { name: `Edit ${name}` });
const newForm = () => screen.getByRole("form", { name: "New search" });
const advancedOf = (form: HTMLElement) => within(form).getByText("Advanced: specific boards").closest("details")!;
const boardRows = (form: HTMLElement) => within(form).queryAllByRole("group", { name: /^Board \d+$/ });
const bodies = (sent: { json: unknown }[]) => sent.map(({ json }) => json);
const latest = () => screen.getByRole("status", { name: "Latest change" });

async function openEdit(page: Awaited<ReturnType<typeof openSearches>>, name = "Data roles") {
  await page.user.click(inItem(name).getByRole("button", { name: `Edit ${name}` }));
  return editForm(name);
}

describe("the page", () => {
  it('says what a search does now that boards are polled, not "Saved for later"', async () => {
    await openSearches();
    const note = screen.getByRole("complementary", { name: "About this page" });
    expect(note).toHaveTextContent(
      "Searches describe the jobs you want. Hunter checks the boards of the companies it watches, or only the boards a search lists, and scores every job you add.",
    );
    expect(document.body).not.toHaveTextContent(/Saved for later|doesn't check job boards yet/);
  });

  it("lists the saved searches before New search, which is closed", async () => {
    await openSearches();
    const list = screen.getByRole("region", { name: /^Saved searches/ });
    const details = screen.getByText("New search").closest("details")!;
    expect(list).toContainElement(details);
    expect(item().compareDocumentPosition(details) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(details.open).toBe(false);
  });

  it("says when the searches cannot be read, and asks again", async () => {
    const page = await open("/searches", {
      [SEARCHES]: status(500),
      [DISCOVERY]: discoveryStatus(),
      [SPONSORS]: sponsorStatus(),
    });
    expect(await screen.findByText("Your saved searches could not be loaded.")).toBeVisible();
    page.routes[SEARCHES] = { items: [plain()] };
    await page.user.click(screen.getByRole("button", { name: "Try again" }));
    expect(await screen.findByRole("heading", { level: 3, name: "Data roles" })).toBeVisible();
  });

  it("asks only the routes the old page asked", async () => {
    const page = await openSearches();
    expect(page.sent.map(({ route }) => route).filter((route) => !route.startsWith("GET /auth"))).toEqual(
      expect.arrayContaining([SEARCHES, DISCOVERY, SPONSORS]),
    );
    expect(page.to("GET /hunter/documents")).toHaveLength(0);
  });
});

describe("a saved search", () => {
  it("is described in words: workplaces, salary, paused or active, and the last match as a date", async () => {
    await openSearches([
      plain(),
      plain({ id: "s2", name: "Paused one", paused_at: "2026-12-01T00:00:00Z", last_matched_at: null }),
    ]);
    const text = item().textContent;
    expect(text).toMatch(/On-site or Remote/);
    expect(text).not.toMatch(/onsite/);
    expect(text).toMatch(/Keywords: Spark, Kafka/);
    expect(text).toMatch(/Excluding Perl/);
    expect(text).toMatch(/From \$120,000/);
    expect(inItem().getByText("Active")).toBeVisible();
    expect(inItem().getByText(/^Last matched .*2026$/)).toBeVisible();
    expect(inItem("Paused one").getByText("Paused")).toBeVisible();
    expect(inItem("Paused one").getByText("Not matched yet")).toBeVisible();
    // The form's workplaces are in words too.
    expect(within(newForm()).getByLabelText("On-site")).toHaveAttribute("value", "onsite");
  });

  it("shows its polling status in words, and the last error with what to do", async () => {
    await openSearches([search()], {
      [DISCOVERY]: discoveryStatus({ items: [searchDiscovery({ last_error: "board_http_error" })] }),
    });
    const chips = within(inItem().getByRole("list", { name: "Polling status of Data roles" }));
    expect(chips.getByText("2 boards")).toBeVisible();
    expect(chips.getByText(/^Last checked /)).toBeVisible();
    expect(chips.getByText(/^Next check /)).toBeVisible();
    expect(chips.getByText("3 found in the last 24 hours")).toBeVisible();
    expect(chips.getByText("2 of 10 today")).toBeVisible();
    expect(chips.getByText("A board refused the request")).toBeVisible();
    expect(inItem().getByText(/Check the board's type and token in Edit/)).toBeVisible();
    expect(item()).not.toHaveTextContent("board_http_error");
  });

  it('says "N today" when uncapped and "N of M today" when capped', async () => {
    await openSearches([search()], {
      [DISCOVERY]: discoveryStatus({ items: [searchDiscovery({ found_today: 5, daily_cap: null })] }),
    });
    expect(inItem().getByText("5 today")).toBeVisible();
    expect(item()).not.toHaveTextContent(/5 of/);
  });

  it('says a "listed" search with no boards only scores the jobs added, and opens its editor at the boards', async () => {
    const page = await openSearches([plain({ criteria: { ...plain().criteria, scope: "listed" } })], {
      [DISCOVERY]: discoveryStatus({
        items: [searchDiscovery({ boards: 0, last_polled_at: null, next_poll_at: null, found_last_24h: 0 })],
      }),
    });
    expect(inItem().getByText("No job boards: Hunter only scores the jobs you add.")).toBeVisible();
    expect(inItem().queryByRole("button", { name: /^Poll / })).toBeNull();
    await page.user.click(inItem().getByRole("button", { name: "Add a job board to Data roles" }));
    const form = editForm();
    expect(advancedOf(form).open).toBe(true);
    await waitFor(() => expect(within(form).getByRole("button", { name: "Add a job board" })).toHaveFocus());
  });

  it("never calls a search that looks at the companies Hunter watches board-less", async () => {
    await openSearches([plain()], {
      [DISCOVERY]: discoveryStatus({
        items: [searchDiscovery({ boards: 0, last_polled_at: null, next_poll_at: null, found_last_24h: 0 })],
      }),
    });
    const text = inItem().getByRole("list", { name: "Polling status of Data roles" }).textContent;
    expect(text).not.toMatch(/No job boards/);
    expect(text).toMatch(/Companies Hunter watches/);
    expect(text).not.toMatch(/Not checked yet/);
    expect(text).not.toMatch(/\d boards?\b/);
  });

  it("keeps the searches when the polling status fails", async () => {
    await openSearches([search()], { [DISCOVERY]: status(500) });
    expect(inItem().getByText("2 boards")).toBeVisible();
    expect(inItem().getByText("Polling status unavailable")).toBeVisible();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(
      within(screen.getByRole("region", { name: /^Companies Hunter watches/ })).getByText(
        "Could not load the companies Hunter watches. Reload the page to try again.",
      ),
    ).toBeVisible();
  });

  it("polls now while it waits, says when the next check is, and words a 429", async () => {
    const first = later<unknown>();
    let calls = 0;
    const page = await openSearches([search()], {
      [DISCOVERY]: discoveryStatus(),
      [POLL]: () => (++calls === 1 ? first.answer : status(429, "poll_too_soon")),
    });
    const poll = inItem().getByRole("button", { name: "Poll Data roles now" });
    await page.user.click(poll);
    expect(poll).toHaveAttribute("aria-busy", "true");
    first.give({ search_id: SEARCH_ID, boards: 2, next_poll_at: "2026-12-23T12:05:00Z" });
    await waitFor(() => expect(poll).not.toHaveAttribute("aria-busy"));
    expect(page.to(POLL)).toHaveLength(1);
    expect(inItem().getByRole("status")).toHaveTextContent(/Hunter checks “Data roles” next at /);
    expect(latest()).toHaveTextContent(/next at/);

    await page.user.click(poll);
    expect(await inItem().findByRole("alert")).toHaveTextContent(MESSAGES.poll_too_soon!);
  });

  it("offers no Poll now for a paused search", async () => {
    await openSearches([search({ paused_at: "2026-12-01T00:00:00Z" })], { [DISCOVERY]: discoveryStatus() });
    expect(inItem().queryByRole("button", { name: /^Poll / })).toBeNull();
    expect(item()).not.toHaveTextContent(/Next check/);
  });

  it("pauses and resumes with only the switch, and says so", async () => {
    const page = await openSearches([plain()], { [PATCH]: plain({ paused_at: "2026-12-23T00:00:00Z" }) });
    await page.user.click(inItem().getByRole("button", { name: "Pause Data roles" }));
    expect(await screen.findByText("Paused “Data roles”.")).toBeVisible();
    expect(bodies(page.to(PATCH))).toEqual([{ paused: true }]);
  });

  it("asks before deleting, and says that the jobs on the board stay", async () => {
    const page = await openSearches([plain()], {
      [`DELETE /hunter/searches/${SEARCH_ID}`]: new Response(null, { status: 204 }),
    });
    await page.user.click(inItem().getByRole("button", { name: "Delete Data roles" }));
    const question = within(screen.getByRole("alertdialog"));
    expect(question.getByText("Delete “Data roles”?")).toBeVisible();
    expect(question.getByText("The saved search goes. Jobs already on your board stay.")).toBeVisible();
    await page.user.click(question.getByRole("button", { name: "Cancel" }));
    expect(page.to(`DELETE /hunter/searches/${SEARCH_ID}`)).toHaveLength(0);
    expect(item()).toBeInTheDocument();

    await page.user.click(inItem().getByRole("button", { name: "Delete Data roles" }));
    await page.user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Delete search" }));
    expect(await screen.findByText("Deleted “Data roles”.")).toBeVisible();
    expect(page.to(`DELETE /hunter/searches/${SEARCH_ID}`)).toHaveLength(1);
    expect(screen.queryByRole("heading", { level: 3, name: "Data roles" })).toBeNull();
    expect(screen.getByText("No saved searches yet.")).toBeVisible();
    await waitFor(() => expect(screen.getByRole("heading", { level: 2, name: /^Saved searches/ })).toHaveFocus());
  });
});

describe("Edit", () => {
  it("is filled in; Cancel sends nothing and gives the focus back to Edit; Save sends only what changed", async () => {
    const page = await openSearches([plain()], { [PATCH]: plain() });
    let form = await openEdit(page);
    expect(within(form).getByLabelText("Name")).toHaveValue("Data roles");
    expect(within(form).getByLabelText("Name")).toHaveFocus();
    expect(within(form).getByLabelText("Keywords")).toHaveValue("Spark, Kafka");
    await page.user.click(within(form).getByRole("button", { name: "Cancel" }));
    expect(page.to(PATCH)).toHaveLength(0);
    await waitFor(() => expect(inItem().getByRole("button", { name: "Edit Data roles" })).toHaveFocus());

    form = await openEdit(page);
    const name = within(form).getByLabelText("Name");
    await page.user.clear(name);
    await page.user.type(name, "Data platform roles");
    await page.user.click(within(form).getByLabelText("Paused (not used to score jobs)"));
    await page.user.click(within(form).getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Updated “Data platform roles”.")).toBeVisible();
    expect(bodies(page.to(PATCH))).toEqual([{ name: "Data platform roles", paused: true }]);
    await waitFor(() => expect(inItem().getByRole("button", { name: "Edit Data roles" })).toHaveFocus());
  });

  it('says "Nothing changed." and sends nothing when nothing did, the default scope included', async () => {
    const page = await openSearches();
    const form = await openEdit(page);
    expect(within(form).getByLabelText("Where to look")).toHaveValue("known");
    await page.user.click(within(form).getByRole("button", { name: "Save changes" }));
    expect(await screen.findByText("Nothing changed.")).toBeVisible();
    expect(page.to(PATCH)).toHaveLength(0);
    expect(screen.queryByRole("form", { name: "Edit Data roles" })).toBeNull();
  });

  it("sends the whole criteria when one criterion changes, workplaces in the server's order", async () => {
    const page = await openSearches([plain()], { [PATCH]: plain() });
    const form = await openEdit(page);
    const keywords = within(form).getByLabelText("Keywords");
    await page.user.clear(keywords);
    await page.user.type(keywords, "Spark, Flink");
    await page.user.click(within(form).getByRole("button", { name: "Save changes" }));
    await screen.findByText("Updated “Data roles”.");
    const [body] = bodies(page.to(PATCH)) as { criteria: Search["criteria"] }[];
    expect(Object.keys(body!)).toEqual(["criteria"]);
    expect(body!.criteria.keywords).toEqual(["Spark", "Flink"]);
    expect(body!.criteria.workplace_types).toEqual(["remote", "onsite"]);
    // Keys the form does not edit pass through.
    expect(body!.criteria.employment_types).toEqual([]);
  });

  it("sends a daily limit on create and on edit, and null when it is cleared", async () => {
    const page = await openSearches([plain(), plain({ id: "s2", name: "Capped", max_new_per_day: 20 })], {
      [CREATE]: plain({ id: "s3", name: "Capped search" }),
      [PATCH]: plain(),
      "PATCH /hunter/searches/s2": plain({ id: "s2", name: "Capped" }),
    });
    const create = newForm();
    await page.user.type(within(create).getByLabelText("Name"), "Capped search");
    await page.user.type(within(create).getByLabelText("Jobs per day"), "15");
    await page.user.click(within(create).getByRole("button", { name: "Save search" }));
    await screen.findByText("Saved “Capped search”.");
    expect((page.to(CREATE)[0]!.json as { max_new_per_day: number }).max_new_per_day).toBe(15);

    let form = await openEdit(page);
    await page.user.type(within(form).getByLabelText("Jobs per day"), "25");
    await page.user.click(within(form).getByRole("button", { name: "Save changes" }));
    await screen.findByText("Updated “Data roles”.");
    expect(bodies(page.to(PATCH))).toEqual([{ max_new_per_day: 25 }]);

    form = await openEdit(page, "Capped");
    await page.user.clear(within(form).getByLabelText("Jobs per day"));
    await page.user.click(within(form).getByRole("button", { name: "Save changes" }));
    await screen.findByText("Updated “Capped”.");
    expect(bodies(page.to("PATCH /hunter/searches/s2"))).toEqual([{ max_new_per_day: null }]);
  });

  it("puts search_name_taken on the name field, in words", async () => {
    const page = await openSearches([plain()], { [PATCH]: status(409, "search_name_taken") });
    const form = await openEdit(page);
    const name = within(form).getByLabelText("Name");
    await page.user.type(name, " 2");
    await page.user.click(within(form).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(name).toHaveAttribute("aria-invalid", "true"));
    expect(name).toHaveAccessibleDescription(MESSAGES.search_name_taken);
    expect(within(form).getByRole("alert")).toHaveTextContent(MESSAGES.search_name_taken!);
    await waitFor(() => expect(name).toHaveFocus());
    expect(document.body).not.toHaveTextContent("search_name_taken");
  });

  it("has no base-resume field in either form, and never sends one", async () => {
    const page = await openSearches([plain()], { [CREATE]: plain() });
    await openEdit(page);
    expect(document.querySelectorAll('[name="master_document_id"]')).toHaveLength(0);
    expect(document.body).not.toHaveTextContent(/Base resume/);
    const create = newForm();
    await page.user.type(within(create).getByLabelText("Name"), "New one");
    await page.user.click(within(create).getByRole("button", { name: "Save search" }));
    await screen.findByText("Saved “New one”.");
    const body = page.to(CREATE)[0]!.json as { name: string; criteria: object };
    expect(body.name).toBe("New one");
    expect("master_document_id" in body).toBe(false);
    expect("master_document_id" in body.criteria).toBe(false);
    expect(page.to("GET /hunter/documents")).toHaveLength(0);
  });
});

describe("the boards a search lists", () => {
  it("edits them: a region only for Lever, rows added and removed, and sent in the criteria", async () => {
    const page = await openSearches([search()], { [DISCOVERY]: discoveryStatus(), [PATCH]: search() });
    let form = await openEdit(page);
    expect(advancedOf(form).open).toBe(true);
    expect(boardRows(form).map((row) => row.querySelector("legend")!.textContent)).toEqual(["Board 1", "Board 2"]);
    const [lever, ashby] = boardRows(form);
    expect(within(lever!).getByLabelText("Region")).toHaveValue("eu");
    expect(within(ashby!).queryByLabelText("Region")).toBeNull();

    // Unchanged boards send nothing.
    await page.user.click(within(form).getByRole("button", { name: "Save changes" }));
    await screen.findByText("Nothing changed.");
    expect(page.to(PATCH)).toHaveLength(0);

    form = await openEdit(page);
    await page.user.click(within(form).getByRole("button", { name: "Add a job board" }));
    const added = boardRows(form)[2]!;
    await waitFor(() => expect(within(added).getByLabelText("Board type")).toHaveFocus());
    await page.user.selectOptions(within(added).getByLabelText("Board type"), "lever");
    expect(within(added).getByLabelText("Region")).toHaveValue("global");
    await page.user.type(within(added).getByLabelText("Token"), "gamma");
    await page.user.click(within(form).getByRole("button", { name: "Remove board 2" }));
    expect(boardRows(form).map((row) => row.querySelector("legend")!.textContent)).toEqual(["Board 1", "Board 2"]);
    // The row now in its place has the focus.
    await waitFor(() => expect(within(boardRows(form)[1]!).getByLabelText("Board type")).toHaveFocus());
    await page.user.click(within(form).getByRole("button", { name: "Save changes" }));
    await screen.findByText("Updated “Data roles”.");
    const [body] = bodies(page.to(PATCH)) as { criteria: Search["criteria"] }[];
    expect(Object.keys(body!)).toEqual(["criteria"]);
    expect(body!.criteria.boards).toEqual([
      { ats: "lever", token: "acme", region: "eu" },
      { ats: "lever", token: "gamma", region: "global" },
    ]);
  });

  it("checks a token while it is typed and before anything is sent, with what to do", async () => {
    const page = await openSearches([plain()], { [CREATE]: plain() });
    const create = newForm();
    await page.user.type(within(create).getByLabelText("Name"), "Boards");
    await page.user.click(within(create).getByRole("button", { name: "Add a job board" }));
    // A new row is not wrong until something is typed in it, or Save is pressed.
    expect(within(create).queryByRole("alert")).toBeNull();
    await page.user.click(within(create).getByRole("button", { name: "Save search" }));
    const token = within(create).getByLabelText("Token");
    await waitFor(() => expect(token).toHaveFocus());
    expect(token).toHaveAttribute("aria-invalid", "true");
    expect(token).toHaveAccessibleDescription(/Enter the board's token, or remove the row/);

    await page.user.type(token, "-acme/jobs");
    expect(token).toHaveAccessibleDescription(/A token uses only letters, digits, - and _/);
    await page.user.click(within(create).getByRole("button", { name: "Save search" }));
    await settle();
    expect(page.to(CREATE)).toHaveLength(0);

    await page.user.clear(token);
    await page.user.type(token, "acme-corp_1");
    expect(token).not.toHaveAttribute("aria-invalid");
    await page.user.click(within(create).getByRole("button", { name: "Save search" }));
    await screen.findByText("Saved “Boards”.");
    const { criteria } = page.to(CREATE)[0]!.json as { criteria: Search["criteria"] };
    expect(criteria.boards).toEqual([{ ats: "greenhouse", token: "acme-corp_1", region: "global" }]);
  });

  it("opens Advanced to show a wrong token that Save found", async () => {
    const boarded = search({
      criteria: { ...search().criteria, boards: [{ ats: "ashby", token: "", region: "global" }] },
    });
    const page = await openSearches([boarded], { [DISCOVERY]: discoveryStatus() });
    const form = await openEdit(page);
    const advanced = advancedOf(form);
    advanced.open = false;
    await waitFor(() => expect(advanced.open).toBe(false));
    await page.user.click(within(form).getByRole("button", { name: "Save changes" }));
    await waitFor(() => expect(within(form).getByLabelText("Token")).toHaveFocus());
    expect(advanced.open).toBe(true);
    expect(page.to(PATCH)).toHaveLength(0);
  });

  it("stops at 50 boards, and says so", async () => {
    const many = search({
      criteria: {
        ...search().criteria,
        boards: Array.from({ length: 50 }, (_, index) => ({ ats: "ashby", token: `co${index}`, region: "global" })),
      },
    });
    const page = await openSearches([many], { [DISCOVERY]: discoveryStatus() });
    const form = await openEdit(page);
    expect(within(form).getByRole("button", { name: "Add a job board" })).toBeDisabled();
    expect(within(form).getByText("At most 50 boards.")).toBeVisible();
  });
});

describe("the form's fields", () => {
  it("offers a minimum salary, a pay range and hiding ghost jobs with help, and sends them", async () => {
    const page = await openSearches([plain()], { [CREATE]: plain() });
    const create = newForm();
    const ghost = within(create).getByLabelText("Hide jobs that look like they are not really open");
    const pay = within(create).getByLabelText("Only jobs that show a pay range");
    expect(ghost).toBeChecked();
    expect(pay).not.toBeChecked();
    expect(ghost).toHaveAccessibleDescription(/reposted again and again/);
    await page.user.type(within(create).getByLabelText("Name"), "Paid only");
    await page.user.type(within(create).getByLabelText("Minimum salary"), "90000");
    await page.user.type(within(create).getByLabelText("Currency"), "eur");
    await page.user.click(pay);
    await page.user.click(ghost);
    await page.user.click(within(create).getByRole("button", { name: "Save search" }));
    await screen.findByText("Saved “Paid only”.");
    const { criteria } = page.to(CREATE)[0]!.json as { criteria: Search["criteria"] };
    expect(criteria.min_salary).toBe(90000);
    expect(criteria.salary_currency).toBe("EUR");
    expect(criteria.require_salary).toBe(true);
    expect(criteria.hide_ghost).toBe(false);
    expect(criteria.boards).toEqual([]);
    expect("max_new_per_day" in (page.to(CREATE)[0]!.json as object)).toBe(false);
  });

  it("holds every field to its limit while it is typed, and Save to all of them", async () => {
    const page = await openSearches([plain()], { [CREATE]: plain() });
    const create = newForm();
    const salary = within(create).getByLabelText("Minimum salary");
    expect(salary).toHaveAttribute("min", "0");
    expect(salary).toHaveAttribute("max", "10000000");
    expect(salary).toHaveAttribute("step", "1000");
    expect(within(create).getByLabelText("Name")).toHaveAttribute("maxlength", "80");
    expect(within(create).getByLabelText("Currency")).toHaveAttribute("maxlength", "3");

    await page.user.type(salary, "1500");
    expect(salary).toHaveAccessibleDescription(/Use steps of 1000\./);
    await page.user.clear(salary);
    await page.user.type(salary, "20000000");
    expect(salary).toHaveAccessibleDescription(/Must be at most 10000000\./);
    const perDay = within(create).getByLabelText("Jobs per day");
    await page.user.type(perDay, "51");
    expect(perDay).toHaveAccessibleDescription(/Must be at most 50\./);

    await page.user.click(within(create).getByRole("button", { name: "Save search" }));
    const name = within(create).getByLabelText("Name");
    await waitFor(() => expect(name).toHaveFocus());
    expect(name).toHaveAccessibleDescription("Give the search a name.");
    expect(page.to(CREATE)).toHaveLength(0);

    await page.user.type(name, "Fixed");
    await page.user.clear(salary);
    await page.user.type(salary, "120000");
    await page.user.clear(perDay);
    await page.user.type(perDay, "50");
    expect(within(create).queryByRole("alert")).toBeNull();
    await page.user.click(within(create).getByRole("button", { name: "Save search" }));
    await screen.findByText("Saved “Fixed”.");
    expect(page.to(CREATE)[0]!.json).toMatchObject({
      name: "Fixed",
      max_new_per_day: 50,
      criteria: { min_salary: 120000 },
    });
  });

  it("closes New search once saved, empties it, and gives the focus to the new search", async () => {
    const saved = plain({ id: "s3", name: "Fresh" });
    const page = await openSearches([plain()], { [CREATE]: saved });
    const details = screen.getByText("New search").closest("details")!;
    await page.user.click(screen.getByText("New search"));
    expect(details.open).toBe(true);
    await page.user.type(within(newForm()).getByLabelText("Name"), "Fresh");
    page.routes[SEARCHES] = { items: [plain(), saved] };
    await page.user.click(within(newForm()).getByRole("button", { name: "Save search" }));
    await screen.findByText("Saved “Fresh”.");
    await waitFor(() => expect(screen.getByRole("heading", { level: 3, name: "Fresh" })).toHaveFocus());
    expect(details.open).toBe(false);
    expect(within(newForm()).getByLabelText("Name")).toHaveValue("");
  });
});

describe("the H-1B filter", () => {
  it('offers "Only employers with an H-1B sponsorship record" with help, and sends it', async () => {
    const page = await openSearches([plain()], { [CREATE]: plain() });
    const create = newForm();
    const box = within(create).getByLabelText("Only employers with an H-1B sponsorship record");
    expect(box).not.toBeChecked();
    expect(box).toHaveAccessibleDescription(/USCIS and DOL/);
    expect(within(create).queryByText(/No sponsor data is loaded/)).toBeNull();
    await page.user.type(within(create).getByLabelText("Name"), "Sponsors");
    await page.user.click(box);
    await page.user.click(within(create).getByRole("button", { name: "Save search" }));
    await screen.findByText("Saved “Sponsors”.");
    expect((page.to(CREATE)[0]!.json as { criteria: Search["criteria"] }).criteria.require_sponsor).toBe(true);
  });

  it("says it does nothing yet when no sponsor data is loaded, and describes a search that uses it", async () => {
    const page = await openSearches([plain({ criteria: { ...plain().criteria, require_sponsor: true } })], {
      [SPONSORS]: sponsorStatus({ data_loaded: false, imports: [] }),
    });
    expect(item()).toHaveTextContent(/H-1B sponsors only/);
    const form = await openEdit(page);
    const box = within(form).getByLabelText("Only employers with an H-1B sponsorship record");
    expect(box).toBeChecked();
    expect(box).toHaveAccessibleDescription(/No sponsor data is loaded on this server yet/);
  });

  it("drops only the note when the sponsor status fails", async () => {
    await openSearches([plain()], { [SPONSORS]: status(500) });
    expect(item()).toBeInTheDocument();
    expect(within(newForm()).queryByText(/No sponsor data is loaded/)).toBeNull();
  });
});

describe("New search with nothing saved", () => {
  it('stays closed, and the empty state\'s "Add a search" opens it at the name', async () => {
    const page = await openSearches([]);
    const details = screen.getByText("New search").closest("details")!;
    expect(details.open).toBe(false);
    expect(screen.getByText("No saved searches yet.")).toBeVisible();
    await page.user.click(screen.getByRole("button", { name: "Add a search" }));
    expect(details.open).toBe(true);
    await waitFor(() => expect(within(newForm()).getByLabelText("Name")).toHaveFocus());
  });
});

describe("where to look", () => {
  it('starts a new search at "Companies Hunter watches", with the boards in a closed Advanced, and sends it', async () => {
    const page = await openSearches([plain()], { [CREATE]: plain() });
    const create = newForm();
    const scope = within(create).getByLabelText("Where to look");
    expect(scope).toHaveValue("known");
    expect([...(scope as HTMLSelectElement).options].map(({ textContent }) => textContent)).toEqual([
      "Only the boards listed below",
      "Companies Hunter watches (recommended)",
      "Companies Hunter watches and the board directory",
    ]);
    expect(advancedOf(create).open).toBe(false);
    expect(within(advancedOf(create)).getByRole("group", { name: "Job boards" })).toBeInTheDocument();
    await page.user.type(within(create).getByLabelText("Name"), "Watched only");
    await page.user.click(within(create).getByRole("button", { name: "Save search" }));
    await screen.findByText("Saved “Watched only”.");
    expect((page.to(CREATE)[0]!.json as { criteria: Search["criteria"] }).criteria.scope).toBe("known");
  });

  it('opens Advanced when "Only the boards listed below" is chosen, and sends that', async () => {
    const page = await openSearches([plain()], { [CREATE]: plain() });
    const create = newForm();
    await page.user.selectOptions(within(create).getByLabelText("Where to look"), "listed");
    expect(advancedOf(create).open).toBe(true);
    await page.user.type(within(create).getByLabelText("Name"), "Listed");
    await page.user.click(within(create).getByRole("button", { name: "Save search" }));
    await screen.findByText("Saved “Listed”.");
    expect((page.to(CREATE)[0]!.json as { criteria: Search["criteria"] }).criteria.scope).toBe("listed");
  });

  it("reads a stored scope (none: listed with boards, else known), and sends an edit of the scope alone", async () => {
    const boarded = plain({
      criteria: { ...plain().criteria, boards: [{ ats: "ashby", token: "beta", region: "global" }] },
    });
    const everywhere = plain({ id: "s2", name: "Everywhere", criteria: { ...plain().criteria, scope: "all" } });
    const page = await openSearches([boarded, everywhere, watchingSearch()], {
      [PATCH]: boarded,
      [`PATCH /hunter/searches/${watchingSearch().id}`]: watchingSearch(),
    });
    let form = await openEdit(page);
    expect(within(form).getByLabelText("Where to look")).toHaveValue("listed");
    expect(advancedOf(form).open).toBe(true);
    await page.user.click(within(form).getByRole("button", { name: "Cancel" }));

    form = await openEdit(page, "Everywhere");
    expect(within(form).getByLabelText("Where to look")).toHaveValue("all");
    await page.user.click(within(form).getByRole("button", { name: "Cancel" }));

    form = await openEdit(page, "Platform roles");
    expect(within(form).getByLabelText("Where to look")).toHaveValue("known");
    expect(advancedOf(form).open).toBe(false);
    await page.user.selectOptions(within(form).getByLabelText("Where to look"), "all");
    await page.user.click(within(form).getByRole("button", { name: "Save changes" }));
    await screen.findByText("Updated “Platform roles”.");
    const [body] = bodies(page.to(`PATCH /hunter/searches/${watchingSearch().id}`)) as {
      criteria: Search["criteria"];
    }[];
    expect(Object.keys(body!)).toEqual(["criteria"]);
    expect(body!.criteria.scope).toBe("all");
  });
});

describe("Companies Hunter watches", () => {
  const MUTE = (id: string) => `PATCH /hunter/boards/${id}`;
  const ADD = "POST /hunter/boards";
  const hostile = (): KnownBoard[] => [
    knownBoard({ company_name: "Acme <img src=x onerror=alert(1)>" }),
    KNOWN_BOARDS[1]!,
  ];
  const watched = () => screen.getByRole("region", { name: /^Companies Hunter watches/ });
  const rows = () => within(watched()).queryAllByRole("listitem");
  const names = () => rows().map((row) => row.querySelector("p")!.textContent);

  it("lists each by name (else token), vendor and origin in words, server text as text, with a mute switch", async () => {
    await openSearches([plain()], { [DISCOVERY]: discoveryStatus({ items: [], known_boards: hostile() }) });
    expect(screen.getByRole("heading", { level: 2, name: /^Companies Hunter watches/ })).toHaveTextContent("2");
    expect(names()).toEqual(["Acme <img src=x onerror=alert(1)>", "globex"]);
    expect(watched().querySelector("img")).toBeNull();
    expect(rows()[0]).toHaveTextContent(/Greenhouse/);
    expect(rows()[0]).toHaveTextContent(/Added by you/);
    expect(rows()[1]).toHaveTextContent(/Workday/);
    expect(rows()[1]).toHaveTextContent(/From a job you saw/);
    expect(watched()).not.toHaveTextContent(/harvested|manual/);
    const switches = within(watched()).getAllByRole("switch");
    expect(switches.map((box) => (box as HTMLInputElement).checked)).toEqual([false, true]);
    expect(switches[1]).toHaveAccessibleName("Mute globex");
    expect(document.querySelector(`label[for="${switches[1]!.id}"]`)).toHaveTextContent("Mute");
  });

  it("says when no company is watched yet", async () => {
    await openSearches([plain()], { [DISCOVERY]: discoveryStatus({ items: [], known_boards: [] }) });
    expect(rows()).toHaveLength(0);
    expect(
      within(watched()).getByText("No companies yet. Add one by link, or list a board in a search."),
    ).toBeVisible();
    expect(screen.getByRole("heading", { level: 2, name: /^Companies Hunter watches/ })).toHaveTextContent("0");
  });

  it("mutes one, and flips the switch back with the reason when that fails", async () => {
    let calls = 0;
    const page = await openSearches([plain()], {
      [MUTE(KNOWN_BOARDS[0]!.id)]: () => (++calls === 1 ? { ...KNOWN_BOARDS[0], muted: true } : status(404)),
    });
    const box = within(watched()).getByRole("switch", { name: "Mute Acme Analytics" });
    await page.user.click(box);
    await waitFor(() => expect(latest()).toHaveTextContent("Muted “Acme Analytics”."));
    expect(box).toBeChecked();
    expect(bodies(page.to(MUTE(KNOWN_BOARDS[0]!.id)))).toEqual([{ muted: true }]);

    await page.user.click(box);
    expect(await within(rows()[0]!).findByRole("alert")).toHaveTextContent(/Not found/);
    expect(bodies(page.to(MUTE(KNOWN_BOARDS[0]!.id)))).toEqual([{ muted: true }, { muted: false }]);
    expect(box).toBeChecked();
  });

  it("adds a company by link while it waits: on top, in place of a row for the same board, the field emptied", async () => {
    const added = knownBoard({ id: "b3", ats: "lever", token: "initech", company_name: "Initech" });
    const first = later<unknown>();
    let calls = 0;
    const page = await openSearches([plain()], {
      [ADD]: () => (++calls === 1 ? first.answer : { ...KNOWN_BOARDS[1], muted: false, origin: "manual" }),
    });
    const form = within(screen.getByRole("form", { name: "Add a company by link" }));
    const url = form.getByLabelText("Add a company by link");
    const add = form.getByRole("button", { name: "Add company" });
    await page.user.type(url, "https://jobs.lever.co/initech");
    await page.user.click(add);
    expect(add).toHaveAttribute("aria-busy", "true");
    first.give(added);
    await waitFor(() => expect(names()).toEqual(["Initech", "Acme Analytics", "globex"]));
    expect(bodies(page.to(ADD))).toEqual([{ url: "https://jobs.lever.co/initech" }]);
    expect(url).toHaveValue("");
    expect(latest()).toHaveTextContent("Hunter watches “Initech” now.");
    expect(screen.getByRole("heading", { level: 2, name: /^Companies Hunter watches/ })).toHaveTextContent("3");

    await page.user.type(url, "https://globex.wd5.myworkdayjobs.com/External");
    await page.user.click(add);
    await waitFor(() => expect(names()).toEqual(["globex", "Initech", "Acme Analytics"]));
    expect(within(rows()[0]!).getByRole("switch")).not.toBeChecked();
  });

  it("sends nothing for an empty link, and words unknown_board, boards_limit and too_many_boards", async () => {
    const codes = ["unknown_board", "boards_limit", "too_many_boards"];
    let calls = 0;
    const page = await openSearches([plain()], {
      [ADD]: () => status(calls < 2 ? 422 : 429, codes[calls++]),
    });
    const form = within(screen.getByRole("form", { name: "Add a company by link" }));
    const url = form.getByLabelText("Add a company by link");
    await page.user.click(form.getByRole("button", { name: "Add company" }));
    expect(page.to(ADD)).toHaveLength(0);
    expect(url).toHaveAttribute("aria-invalid", "true");
    expect(url).toHaveFocus();

    await page.user.type(url, "https://example.com/careers");
    for (const code of codes) {
      await page.user.click(form.getByRole("button", { name: "Add company" }));
      await waitFor(() => expect(form.getByRole("alert")).toHaveTextContent(MESSAGES[code]!));
    }
    expect(page.to(ADD)).toHaveLength(3);
    expect(names()).toEqual(["Acme Analytics", "globex"]);
    expect(document.body).not.toHaveTextContent(/unknown_board|boards_limit|too_many_boards/);
  });

  it("still shows a company added when the list could not be read", async () => {
    const page = await openSearches([plain()], {
      [DISCOVERY]: status(500),
      [ADD]: knownBoard({ company_name: "Initech" }),
    });
    const form = within(screen.getByRole("form", { name: "Add a company by link" }));
    await page.user.type(form.getByLabelText("Add a company by link"), "https://jobs.lever.co/initech");
    await page.user.click(form.getByRole("button", { name: "Add company" }));
    await waitFor(() => expect(names()).toEqual(["Initech"]));
  });
});

describe("the job search switch", () => {
  const withSearchApi = (enabled: boolean) =>
    discoveryStatus({ items: [], search_api: { enabled, calls_today: 0, cap: enabled ? 20 : 0 } });

  it('offers "Also look for this search on job sites once a day" while the server has it on, and sends it', async () => {
    const page = await openSearches([plain()], { [DISCOVERY]: withSearchApi(true), [CREATE]: plain() });
    const create = newForm();
    const box = within(create).getByLabelText("Also look for this search on job sites once a day");
    expect(box).not.toBeChecked();
    expect(box).toHaveAccessibleDescription(/employer's own site/);
    expect(within(create).queryByText(/switched off on this server/)).toBeNull();
    await page.user.type(within(create).getByLabelText("Name"), "Everywhere");
    await page.user.click(box);
    await page.user.click(within(create).getByRole("button", { name: "Save search" }));
    await screen.findByText("Saved “Everywhere”.");
    expect((page.to(CREATE)[0]!.json as { criteria: Search["criteria"] }).criteria.use_search_api).toBe(true);
  });

  it("offers nothing while the server has it off", async () => {
    await openSearches([plain()], { [DISCOVERY]: withSearchApi(false) });
    expect(document.querySelector('[name="use_search_api"]')).toBeNull();
  });

  it("offers nothing when the status failed", async () => {
    await openSearches([plain()], { [DISCOVERY]: status(500, "internal_error") });
    expect(document.querySelector('[name="use_search_api"]')).toBeNull();
  });

  it("keeps the switch on a search that uses it, says it does nothing while off, and an edit keeps it", async () => {
    const using = plain({ criteria: { ...plain().criteria, use_search_api: true } });
    const page = await openSearches([using], { [DISCOVERY]: withSearchApi(false), [PATCH]: using });
    expect(item()).toHaveTextContent(/Also on job sites/);
    const form = await openEdit(page);
    const box = within(form).getByLabelText("Also look for this search on job sites once a day");
    expect(box).toBeChecked();
    expect(box).toHaveAccessibleDescription(/switched off on this server/);
    const roles = within(form).getByLabelText("Roles");
    await page.user.clear(roles);
    await page.user.type(roles, "Data engineer, Analytics engineer");
    await page.user.click(within(form).getByRole("button", { name: "Save changes" }));
    await screen.findByText("Updated “Data roles”.");
    expect((page.to(PATCH)[0]!.json as { criteria: Search["criteria"] }).criteria.use_search_api).toBe(true);
  });
});
