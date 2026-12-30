import { fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CronPage } from "@/apps/cron/CronPage.tsx";
import { ENDLESS } from "../../page-worker.ts";
import { address, open } from "./open.tsx";

const heading = (name: string | RegExp) => screen.getByRole("heading", { level: 2, name });
/** The heading once the search has answered. */
const foundHeading = (name: string | RegExp) => screen.findByRole("heading", { level: 2, name });
const field = (name: string) => screen.getByRole("textbox", { name });
const pressed = (name: string) => screen.getByRole("button", { name }).getAttribute("aria-pressed") === "true";
const days = () =>
  ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"].filter((day) => pressed(day));
const runs = () => screen.getByRole("region", { name: "Next runs" });

beforeEach(() => {
  vi.useFakeTimers({ now: new Date("2026-01-05T04:48:00Z"), toFake: ["Date"] });
});

describe("the schedule", () => {
  it("shows a first visit the sample, with nothing in the address but the open view", () => {
    open(<CronPage />, "/cron");
    expect(heading("Every 15 minutes, from 9:00 AM to 5:45 PM, Monday through Friday")).toBeVisible();
    expect(days()).toEqual(["Monday", "Tuesday", "Wednesday", "Thursday", "Friday"]);
    expect(address()).toBe("#cron");
    expect(localStorage).toHaveLength(0);
  });

  it("keeps the expression, the fields, the days, the dial and the runs in step", async () => {
    const { user } = open(<CronPage />, "/cron?tz=UTC&expr=0+9+*+*+1-5");
    await user.click(screen.getByRole("button", { name: "Saturday" }));
    expect(field("Cron expression")).toHaveValue("0 9 * * 1-6");
    expect(field("Weekday Mon to Sat")).toHaveValue("1-6");

    // An emptied field means every hour, and what is typed next is not added to a "*".
    await user.clear(field("Hour 9 AM"));
    expect(field("Cron expression")).toHaveValue("0 * * * 1-6");
    expect(field("Hour every hour")).toHaveValue("");
    await user.type(field("Hour every hour"), "22-");
    expect(heading("Not a schedule yet")).toBeVisible();
    expect(field("Cron expression")).toBeInvalid();
    expect(screen.getByText("Fix the expression to see when it runs")).toBeVisible();
    expect(screen.getByRole("button", { name: "Saturday" })).toBeDisabled();

    await user.type(field("Hour"), "23");
    expect(heading(/10:00 PM/)).toBeVisible();
    expect(screen.getByRole("img", { name: /from 10 PM to 11 PM, once in each hour/ })).toBeVisible();
    expect(within(runs()).getByText("Today, 10:00 PM")).toBeVisible();
  });

  it("does not take the last weekday away", async () => {
    const { user } = open(<CronPage />, "/cron?expr=0+9+*+*+3");
    await user.click(screen.getByRole("button", { name: "Wednesday" }));
    expect(field("Cron expression")).toHaveValue("0 9 * * 3");
    expect(screen.getByRole("status")).toHaveTextContent("It has to run on at least one day.");
  });

  it("says that a date and a weekday are taken either way", () => {
    open(<CronPage />, "/cron?expr=0+9+1+*+1");
    expect(screen.getByText(/cron takes either/)).toBeVisible();
    expect(days()).toEqual(["Monday"]);
  });

  it("suggests values for the field in use", async () => {
    const { user } = open(<CronPage />, "/cron?expr=0+9+*+*+*");
    await user.click(field("Month every month"));
    const group = screen.getByRole("group", { name: "Suggestions for month" });
    await user.click(within(group).getAllByRole("button")[1]!);
    expect(field("Cron expression")).toHaveValue("0 9 * */3 *");
  });

  it("marks a run the clocks move, and says why", () => {
    vi.setSystemTime(new Date("2026-03-07T12:00:00Z"));
    open(<CronPage />, "/cron?expr=30+2+*+*+*&tz=America/New_York");
    expect(within(runs()).getByText("Tomorrow, 3:00 AM")).toBeVisible();
    expect(within(runs()).getByText("clocks go forward")).toBeVisible();
    expect(within(runs()).getByText(/that time does not exist that day/)).toBeVisible();
  });

  it("saves a change and drops the link's settings, and copies a link to what is shown", async () => {
    const { user, copied } = open(<CronPage />, "/cron?expr=0+9+*+*+*#cron");
    expect(localStorage).toHaveLength(0);
    await user.click(screen.getByRole("button", { name: "Hourly" }));
    expect(address()).toBe("#cron");
    expect(JSON.parse(localStorage.getItem("rj-inspector:state")!)).toMatchObject({ cronExpr: "0 * * * *" });
    await user.click(screen.getByRole("button", { name: "Copy link" }));
    await user.click(screen.getByRole("button", { name: "Copy" }));
    expect(copied).toEqual(["https://rjasti.com/cron?expr=0+*+*+*+*#cron", "0 * * * *"]);
    expect(await screen.findByText("Expression copied")).toBeInTheDocument();
  });

  it("reads the runs on another clock, and keeps the choice", async () => {
    const { user } = open(<CronPage />, "/cron?expr=0+9+*+*+*&tz=UTC");
    expect(within(runs()).getByText("Today, 9:00 AM")).toBeVisible();
    await user.selectOptions(screen.getByRole("combobox", { name: "On the clock of" }), "Asia/Tokyo");
    // It is 13:48 in Tokyo.
    expect(within(runs()).getByText("Tomorrow, 9:00 AM")).toBeVisible();
    expect(JSON.parse(localStorage.getItem("rj-inspector:state")!)).toMatchObject({ cronZone: "Asia/Tokyo" });
  });
});

describe("the pattern", () => {
  const link = "/cron?pattern=(%3F%3Cuser%3E%5B%5Cw.%5D%2B)%40example&flags=g&text=ada%40example+bo%40example#regex";

  it("lists every match with its groups, and marks them in the text", async () => {
    open(<CronPage />, link);
    expect(await foundHeading("2 matches")).toBeVisible();
    const matches = within(screen.getByRole("region", { name: "Matches" })).getAllByRole("listitem");
    expect(matches.map((match) => match.textContent)).toEqual(["ada@example0–11userada", "bo@example12–22userbo"]);
    expect([...document.querySelectorAll("mark")].map((mark) => mark.textContent)).toEqual([
      "ada@example",
      "bo@example",
    ]);
  });

  it("replaces, and copies what comes out", async () => {
    const { user, copied } = open(<CronPage />, link);
    await user.click(field("Replace each match with"));
    await user.paste("$<user>");
    expect(await screen.findByLabelText("The text with its matches replaced")).toHaveTextContent("ada bo");
    await user.click(screen.getByRole("button", { name: "Copy the result" }));
    expect(copied).toEqual(["ada bo"]);
  });

  it("says so when a link leaves the text out", async () => {
    const { user, copied } = open(<CronPage />, link);
    fireEvent.change(field("Text to search"), { target: { value: "a".repeat(2000) } });
    await user.click(screen.getByRole("button", { name: "Copy link" }));
    expect(await screen.findByText("The link leaves the text out: it is too long.")).toBeVisible();
    expect(copied[0]).not.toContain("text=");
  });

  it("switches flags, and explains a pattern that does not compile", async () => {
    const { user } = open(<CronPage />, link);
    await user.click(screen.getByRole("button", { name: /^g:/ }));
    expect(await foundHeading("1 match")).toBeVisible();
    fireEvent.change(field("Regular expression, without the slashes"), { target: { value: "(a" } });
    expect(await foundHeading("Not a pattern yet")).toBeVisible();
    expect(field("Regular expression, without the slashes")).toHaveAccessibleDescription(/group/i);
  });

  it("does not take a very long pattern apart, which would hold up the page", async () => {
    open(<CronPage />, link);
    // Each bracket looks for its end through all of the rest.
    fireEvent.change(field("Regular expression, without the slashes"), { target: { value: "[".repeat(100_000) } });
    expect(screen.getByText(/longer than 2,000 characters is not taken apart/)).toBeVisible();
    expect(screen.queryAllByRole("term")).toEqual([]);
    expect(await foundHeading("Not a pattern yet")).toBeVisible();
  });

  it("shows a match as text, whatever is in it", async () => {
    open(
      <CronPage />,
      `/cron?pattern=${encodeURIComponent("<img.*>")}&text=${encodeURIComponent("<img src=x onerror=alert(1)>")}#regex`,
    );
    expect(await foundHeading("1 match")).toBeVisible();
    expect(document.querySelector("img")).toBeNull();
  });

  it("stops a search that does not finish, and goes on with the next one", async () => {
    const { user } = open(<CronPage />, `/cron?pattern=(a%2B)%2B%24&flags=&text=${ENDLESS}#regex`);
    expect(
      await screen.findByRole("heading", { level: 2, name: "Too slow to finish" }, { timeout: 3000 }),
    ).toBeVisible();
    expect(field("Regular expression, without the slashes")).toHaveAccessibleDescription(/stopped after a second/);
    await user.click(screen.getByRole("button", { name: "ISO date" }));
    expect(await foundHeading(/match/)).toBeVisible();
  });
});
