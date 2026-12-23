import { within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { Metrics } from "@/api/types";
import { DOCUMENTS, experiment, metrics, noMetrics, report } from "../stand-in";
import { address, heading, later, open, screen, status, waitFor } from "./page";

const METRICS = "GET /hunter/metrics?days=30";
const REPORT = "GET /hunter/insights/retargeting";

async function openInsights(answers: Parameters<typeof open>[1] = {}) {
  const page = await open("/insights", { [METRICS]: metrics(), [REPORT]: report(), ...answers });
  await heading("Insights");
  return page;
}

const windowButton = (name: string | RegExp) =>
  within(screen.getByRole("group", { name: "Reporting window" })).getByRole("button", { name });
const panel = (name: string | RegExp) => within(screen.getByRole("region", { name }));
/** What a list of bars says, bar by bar. */
const bars = (name: string) =>
  within(screen.getByRole("list", { name }))
    .getAllByRole("listitem")
    .map(({ textContent }) => textContent);

describe("the figures", () => {
  it("shows the response rate, the funnel's seven stages, and the splits in words", async () => {
    await openInsights();
    const rate = await screen.findByRole("region", { name: "Response rate" });
    expect(rate).toHaveTextContent("Response rate25.0%Of 4 sent in the last 30 days");
    expect(bars("Applications at each stage")).toEqual([
      "Tailored4",
      "Submitted4",
      "Responded1",
      "Interviewing1",
      "Offers0",
      "Rejected1",
      "Ghosted1",
    ]);
    // A split of one part says nothing, and is left out.
    expect(screen.queryByRole("region", { name: "By apply mode" })).toBeNull();
    expect(bars("Applications sent, by source")).toEqual([
      "A link you added31 responded · 33.3%",
      "Not recorded10 responded · 0.0%",
    ]);
    expect(bars("Applications sent, by base resume")).toEqual([
      "Platform resume31 responded · 33.3%",
      "Deleted resume10 responded · 0.0%",
    ]);
    // A resume is named, never shown by its id.
    expect(document.body.textContent).not.toContain("7d9f0c1e");
    expect(windowButton("30 days")).toHaveAttribute("aria-pressed", "true");
  });

  it('writes "—" for a rate with nothing to measure it by, never 0.0% or NaN', async () => {
    const odd = metrics({
      by_source: [
        { key: "link", submitted: 0, responded: 0, response_rate: 0, label: null },
        { key: "board", submitted: 2, responded: 1, response_rate: 0.5, label: null },
      ],
    });
    await openInsights({ [METRICS]: odd });
    expect(await screen.findByText("0 responded · —")).toBeVisible();
    expect(document.body.textContent).not.toMatch(/NaN/);
  });

  it("keeps the figures on screen, marked busy, until the new window's arrive", async () => {
    const ninety = later<Metrics>();
    const { user, to } = await openInsights({ "GET /hunter/metrics?days=90": () => ninety.answer });
    await screen.findByText("Of 4 sent in the last 30 days");
    await user.click(windowButton("90 days"));
    expect(windowButton("90 days")).toHaveAttribute("aria-pressed", "true");
    expect(windowButton("90 days")).toHaveAttribute("aria-busy", "true");
    expect(screen.getByText("Of 4 sent in the last 30 days")).toBeVisible();
    expect(screen.getByText("Of 4 sent in the last 30 days").closest("[aria-busy]")).toHaveAttribute(
      "aria-busy",
      "true",
    );
    ninety.give(metrics({ days: 90, funnel: { ...metrics().funnel, submitted: 9 } }));
    expect(await screen.findByText("Of 9 sent in the last 90 days")).toBeVisible();
    expect(document.querySelector("[aria-busy]")).toBeNull();
    expect(await screen.findByText("Showing the last 90 days.")).toBeVisible();
    expect(to("GET /hunter/metrics?days=90")).toHaveLength(1);
    // Back to a window that was seen: it is there at once.
    await user.click(windowButton("30 days"));
    expect(await screen.findByText("Of 4 sent in the last 30 days")).toBeVisible();
  });

  it("takes a custom range in a dialog, with a first day no later than the last", async () => {
    const range = "GET /hunter/metrics?start_date=2026-11-01&end_date=2026-11-30";
    const { user, to } = await openInsights({
      [range]: metrics({ days: 30, start_date: "2026-11-01", end_date: "2026-11-30" }),
    });
    await user.click(windowButton("Custom"));
    const dialog = within(screen.getByRole("dialog", { name: "Custom range" }));
    const from = dialog.getByLabelText("From");
    const to_ = dialog.getByLabelText("To");
    await user.type(from, "2026-12-01");
    await user.clear(to_);
    await user.type(to_, "2026-11-30");
    await user.click(dialog.getByRole("button", { name: "Show these days" }));
    expect(dialog.getByRole("alert")).toHaveTextContent("Choose a first day that is no later than the last.");
    expect(to(range)).toEqual([]);

    await user.clear(from);
    await user.type(from, "2026-11-01");
    await user.click(dialog.getByRole("button", { name: "Show these days" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(await screen.findByText("Of 4 sent between 2026-11-01 and 2026-11-30")).toBeVisible();
    expect(windowButton(/Nov/)).toHaveAttribute("aria-pressed", "true");
    expect(windowButton("30 days")).toHaveAttribute("aria-pressed", "false");
    expect(to(range)).toHaveLength(1);
    expect(await screen.findByText("Showing custom range from 2026-11-01 to 2026-11-30.")).toBeVisible();
  });

  it("gives up a custom range with Cancel, and the focus goes back", async () => {
    const { user } = await openInsights();
    await user.click(windowButton("Custom"));
    await user.click(within(screen.getByRole("dialog")).getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(windowButton("Custom")).toHaveFocus();
    expect(windowButton("30 days")).toHaveAttribute("aria-pressed", "true");
  });

  it("has an empty state of its own for each window", async () => {
    const { user } = await openInsights({
      [METRICS]: noMetrics(),
      "GET /hunter/metrics?days=365": noMetrics({ days: 365 }),
      "GET /hunter/metrics?start_date=2026-11-01&end_date=2026-11-30": noMetrics({
        start_date: "2026-11-01",
        end_date: "2026-11-30",
      }),
    });
    expect(await screen.findByText("No applications sent in the last 30 days.")).toBeVisible();
    expect(screen.getByText("Try a longer window: 90 days or 1 year.")).toBeVisible();
    await user.click(windowButton("1 year"));
    expect(await screen.findByText("Insights appear once you've sent your first application.")).toBeVisible();
    expect(screen.getByRole("link", { name: "Open Jobs" })).toHaveAttribute("href", "/hunter/jobs");
    await user.click(windowButton("Custom"));
    const dialog = within(screen.getByRole("dialog"));
    await user.type(dialog.getByLabelText("From"), "2026-11-01");
    await user.clear(dialog.getByLabelText("To"));
    await user.type(dialog.getByLabelText("To"), "2026-11-30");
    await user.click(dialog.getByRole("button", { name: "Show these days" }));
    expect(await screen.findByText("No applications sent between 2026-11-01 and 2026-11-30.")).toBeVisible();
  });

  it("says when the figures could not be loaded, and tries again", async () => {
    const { user, routes } = await openInsights({ [METRICS]: status(500) });
    expect(await screen.findByText("Insights could not be loaded.")).toBeVisible();
    routes[METRICS] = metrics();
    await user.click(screen.getAllByRole("button", { name: "Try again" })[0] as HTMLElement);
    expect(await screen.findByText("Of 4 sent in the last 30 days")).toBeVisible();
  });
});

describe("retargeting suggestions", () => {
  it("shows the period and each suggestion as text, with actions to where each is done", async () => {
    const { user } = await openInsights();
    await screen.findByRole("region", { name: /^Retargeting suggestions/ });
    const suggestions = panel(/^Retargeting suggestions/);
    expect(await suggestions.findByText(/^From .+ to .+\. Hunter looks again every two weeks\.$/)).toBeVisible();
    const items = suggestions.getAllByRole("listitem");
    expect(items).toHaveLength(3);
    const [search, fit, leader] = items.map((node) => within(node)) as [
      ReturnType<typeof within>,
      ReturnType<typeof within>,
      ReturnType<typeof within>,
    ];
    expect(search.getByText("Search with no replies")).toBeVisible();
    // Server text is text, never markup.
    expect(
      search.getByText('Nothing you applied to from "<b>Data</b>" has answered. Edit its criteria.'),
    ).toBeVisible();
    expect(document.querySelector("main b")).toBeNull();
    expect(search.getByText("Based on 8 sent and 0 answered.")).toBeVisible();
    expect(search.getByRole("link", { name: "Edit the search: opens Searches" })).toHaveAttribute(
      "href",
      "/hunter/searches",
    );
    expect(fit.getByRole("link", { name: "Raise the minimum fit score: opens Profile" })).toHaveAttribute(
      "href",
      "/hunter/profile",
    );
    expect(leader.getByRole("button", { name: "Make the winner active" })).toBeVisible();
    expect(search.getByRole("button", { name: "Dismiss: A search is not getting responses" })).toBeVisible();
    await user.click(search.getByRole("link", { name: /Edit the search/ }));
    expect(await heading("Searches")).toBeVisible();
    expect(address()).toBe("/hunter/searches");
  });

  it("stops the experiment and makes its winner the default only after a question", async () => {
    const { user, to } = await openInsights({
      "POST /hunter/experiments/experiment-1/stop": { ...experiment(), status: "stopped" },
      "GET /hunter/documents": DOCUMENTS,
    });
    const act = await screen.findByRole("button", { name: "Make the winner active" });
    await user.click(act);
    const question = within(screen.getByRole("alertdialog"));
    expect(question.getByRole("heading", { name: "Stop the experiment and make the winner active?" })).toBeVisible();
    await user.click(question.getByRole("button", { name: "Cancel" }));
    expect(to("POST /hunter/experiments/experiment-1/stop")).toEqual([]);
    await user.click(act);
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Stop and make active" }));
    expect(await screen.findByText("Experiment stopped. The winning resume is now your default.")).toBeVisible();
    expect(screen.getByText("Done: the winning resume is now your default.")).toBeVisible();
    expect(to("POST /hunter/experiments/experiment-1/stop").map(({ json }) => json)).toEqual([{ adopt_winner: true }]);
  });

  it("dismisses one, shows the report the server answers with, and keeps the focus in the list", async () => {
    const left = report({ dismissed_count: 1 });
    left.suggestions = left.suggestions.slice(1);
    const { user, to } = await openInsights({ "POST /hunter/insights/retargeting/report-1/dismiss": left });
    await user.click(await screen.findByRole("button", { name: "Dismiss: A search is not getting responses" }));
    expect(await screen.findByText("Suggestion dismissed.")).toBeVisible();
    expect(to("POST /hunter/insights/retargeting/report-1/dismiss").map(({ json }) => json)).toEqual([
      { suggestion_id: "search_no_response:search-1" },
    ]);
    expect(panel(/^Retargeting suggestions/).getAllByRole("listitem")).toHaveLength(2);
    expect(screen.getByText("1 suggestion dismissed.")).toBeVisible();
    await waitFor(() =>
      expect(screen.getByRole("button", { name: "Dismiss: Low-fit applications are not answering" })).toHaveFocus(),
    );
  });

  it("says when there is nothing to suggest", async () => {
    await openInsights({ [REPORT]: report({ suggestions: [] }) });
    expect(await screen.findByText("No suggestions for this period")).toBeVisible();
  });

  it("stays out of the way on a server without them", async () => {
    await openInsights({ [REPORT]: status(404) });
    await screen.findByText("Of 4 sent in the last 30 days");
    expect(screen.queryByRole("region", { name: /Retargeting/ })).toBeNull();
  });

  it("says when they could not be loaded", async () => {
    await openInsights({ [REPORT]: status(500) });
    expect(await screen.findByText("Could not load the suggestions.")).toBeVisible();
  });
});
