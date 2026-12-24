/**
 * The shared window and the header's "Updated" and Refresh (R13), ported from
 * `frontend/tests/admin.test.js`: presets, the custom range's rules, one window for Overview
 * and Visitors, only the latest window's answers painting, and Refresh for the open tab alone.
 */
import { fireEvent, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { todayIso, toIsoDate } from "@/domain/window";
import { adminRoutes, ipReport, ipRow } from "../answers";
import { heading, later, open, type Sent, screen, settle, status, waitFor } from "./page";

const picker = () => screen.getByRole("group", { name: "Reporting window" });
const pressed = () =>
  within(picker())
    .getAllByRole("button")
    .filter((button) => button.getAttribute("aria-pressed") === "true")
    .map((button) => button.textContent);

const windowOf = (request: Sent) =>
  request.query.has("start_date")
    ? `${request.query.get("start_date")}..${request.query.get("end_date")}`
    : request.query.get("days");

const analytics = (sent: Sent[]) => sent.filter(({ route }) => route.startsWith("GET /admin/analytics/"));
const daysAgo = (days: number) => toIsoDate(new Date(Date.now() - days * 86_400_000));

describe("the reporting window", () => {
  it("starts at 30 days, and reloads the open tab, then the other, for a preset", async () => {
    const { sent, user: person } = await open("/", adminRoutes());
    await heading("Overview");
    await waitFor(() => expect(analytics(sent)).toHaveLength(5));
    expect(pressed()).toEqual(["30 days"]);
    expect(analytics(sent).map(windowOf)).toEqual(Array(5).fill("30"));
    sent.length = 0;

    await person.click(within(picker()).getByRole("button", { name: "7 days" }));
    expect(pressed()).toEqual(["7 days"]);
    await waitFor(() => expect(analytics(sent).filter((request) => windowOf(request) === "7")).toHaveLength(5));
    expect(sent.some(({ route }) => route.endsWith("/ip-activity"))).toBe(false);

    await person.click(screen.getByRole("link", { name: "Visitors" }));
    await heading("Visitors");
    await waitFor(() =>
      expect(sent.filter(({ route }) => route.endsWith("/ip-activity")).map(windowOf)).toEqual(["7"]),
    );
    expect(pressed()).toEqual(["7 days"]);
  });

  it("offers every preset and a custom range, on Overview and Visitors only", async () => {
    const { user: person } = await open("/", adminRoutes());
    await heading("Overview");
    expect(
      within(picker())
        .getAllByRole("button")
        .map((button) => button.textContent),
    ).toEqual(["7 days", "30 days", "90 days", "1 year", "Custom"]);
    await person.click(within(picker()).getByRole("button", { name: "1 year" }));
    expect(pressed()).toEqual(["1 year"]);
    await person.click(screen.getByRole("link", { name: "Users" }));
    await heading("Users");
    expect(screen.queryByRole("group", { name: "Reporting window" })).toBeNull();
    await person.click(screen.getByRole("link", { name: "Overview" }));
    await heading("Overview");
    expect(pressed()).toEqual(["1 year"]);
  });

  it("takes a custom range only with the start no later than the end, and up to today", async () => {
    const { sent, user: person } = await open("/", adminRoutes());
    await heading("Overview");
    await waitFor(() => expect(analytics(sent)).toHaveLength(5));
    sent.length = 0;

    await person.click(within(picker()).getByRole("button", { name: "Custom" }));
    const dialog = await screen.findByRole("dialog", { name: "Custom date range" });
    const apply = within(dialog).getByRole("button", { name: "Apply" });

    fireEvent.change(within(dialog).getByLabelText("From"), { target: { value: daysAgo(3) } });
    fireEvent.change(within(dialog).getByLabelText("To"), { target: { value: daysAgo(5) } });
    await person.click(apply);
    expect(within(dialog).getByRole("alert")).toHaveTextContent("The start date has to be on or before the end date.");

    fireEvent.change(within(dialog).getByLabelText("To"), {
      target: { value: toIsoDate(new Date(Date.now() + 2 * 86_400_000)) },
    });
    await person.click(apply);
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Choose dates no later than today.");

    fireEvent.change(within(dialog).getByLabelText("From"), { target: { value: daysAgo(400) } });
    fireEvent.change(within(dialog).getByLabelText("To"), { target: { value: todayIso() } });
    await person.click(apply);
    expect(within(dialog).getByRole("alert")).toHaveTextContent("Choose a range of at most a year.");
    await settle();
    expect(analytics(sent)).toEqual([]);

    fireEvent.change(within(dialog).getByLabelText("From"), { target: { value: daysAgo(13) } });
    await person.click(apply);
    expect(screen.queryByRole("dialog")).toBeNull();
    const range = `${daysAgo(13)}..${todayIso()}`;
    await waitFor(() => expect(analytics(sent).map(windowOf)).toEqual(Array(5).fill(range)));
    const custom = within(picker()).getByRole("button", { name: /–/ });
    expect(custom).toHaveAttribute("aria-pressed", "true");
    expect(pressed()).toHaveLength(1);

    // Reset is the live page's: back to 30 days.
    await person.click(custom);
    await person.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Reset" }));
    expect(pressed()).toEqual(["30 days"]);
    expect(within(picker()).getByRole("button", { name: "Custom" })).toHaveAttribute("aria-pressed", "false");
  });

  it("paints only the latest window when an earlier one answers last", async () => {
    const year = later<unknown>();
    const { user: person } = await open("/visitors", {
      ...adminRoutes(),
      "GET /admin/analytics/ip-activity": ({ query }: Sent) =>
        query.get("days") === "365"
          ? year.answer
          : ipReport([ipRow({ ip_address: query.get("days") === "7" ? "198.51.100.7" : "198.51.100.30" })]),
    });
    await heading("Visitors");
    expect(await screen.findByText("198.51.100.30")).toBeVisible();
    await person.click(within(picker()).getByRole("button", { name: "1 year" }));
    await person.click(within(picker()).getByRole("button", { name: "7 days" }));
    expect(await screen.findByText("198.51.100.7")).toBeVisible();
    year.give(ipReport([ipRow({ ip_address: "198.51.100.65" })]));
    await settle();
    expect(screen.queryByText("198.51.100.65")).toBeNull();
    expect(screen.getByText("198.51.100.7")).toBeVisible();
    expect(pressed()).toEqual(["7 days"]);
  });
});

describe("Updated and Refresh", () => {
  it("say when the open tab last loaded, and reload it alone, though its window is unchanged", async () => {
    const { sent, user: person } = await open("/", adminRoutes());
    await heading("Overview");
    const updated = () => screen.getByText(/^Updated /);
    await waitFor(() => expect(updated()).toBeVisible());
    await waitFor(() => expect(analytics(sent)).toHaveLength(5));
    sent.length = 0;

    const refresh = screen.getByRole("button", { name: "Refresh this tab" });
    await person.click(refresh);
    await waitFor(() => expect(analytics(sent)).toHaveLength(5));
    expect(analytics(sent).map(windowOf)).toEqual(Array(5).fill("30"));
    expect(sent.some(({ route }) => route.endsWith("/ip-activity"))).toBe(false);
    await waitFor(() => expect(refresh).not.toHaveAttribute("aria-busy"));
    expect(updated()).toBeVisible();
  });

  it("leave a failed Refresh to its panel: no unhandled rejection", async () => {
    // `refetchQueries(..., { throwOnError: true })` rejects when a panel fails, and the
    // button's handler is not awaited by anyone.
    const rejections: unknown[] = [];
    const onRejection = (reason: unknown) => void rejections.push(reason);
    process.on("unhandledRejection", onRejection);
    try {
      const { routes, user: person } = await open("/", adminRoutes());
      await heading("Overview");
      await waitFor(() => expect(screen.getByText(/^Updated /)).toBeVisible());
      routes["GET /admin/analytics/funnel"] = () => status(500);

      const refresh = screen.getByRole("button", { name: "Refresh this tab" });
      await person.click(refresh);
      await waitFor(() => expect(refresh).not.toHaveAttribute("aria-busy"));
      await settle();
      expect(rejections).toEqual([]);
    } finally {
      process.off("unhandledRejection", onRejection);
    }
  });

  it("ask for no analytics on a tab that shows none, even on Refresh", async () => {
    const { sent, user: person } = await open("/logs", adminRoutes());
    await heading("Logs");
    await waitFor(() => expect(sent.some(({ route }) => route.startsWith("GET /admin/logs"))).toBe(true));
    const before = sent.length;
    await person.click(screen.getByRole("button", { name: "Refresh this tab" }));
    await waitFor(() => expect(sent.length).toBeGreaterThan(before));
    await settle();
    expect(sent.slice(before).every(({ route }) => route.startsWith("GET /admin/logs"))).toBe(true);
    expect(analytics(sent)).toEqual([]);
  });

  it("follow the open tab: Visitors' own time, not Overview's", async () => {
    const visitors = later<unknown>();
    const { user: person } = await open("/", {
      ...adminRoutes(),
      "GET /admin/analytics/ip-activity": () => visitors.answer,
    });
    await heading("Overview");
    await waitFor(() => expect(screen.getByText(/^Updated /)).toBeVisible());
    await person.click(screen.getByRole("link", { name: "Visitors" }));
    await heading("Visitors");
    expect(screen.queryByText(/^Updated /)).toBeNull();
    visitors.give(ipReport());
    await waitFor(() => expect(screen.getByText(/^Updated /)).toBeVisible());
  });
});
