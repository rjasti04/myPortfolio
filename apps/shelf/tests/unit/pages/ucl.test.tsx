import { fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { UclPage } from "@/apps/ucl/UclPage.tsx";
import { fill, play, read, start, write } from "@/engines/bracket/bracket.ts";
import { UCL } from "@/engines/bracket/ucl.ts";
import { open } from "./open.tsx";

const KEY = "ucl-predictor-state";
const complete = write(UCL, fill(UCL, start(UCL)));

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const status = () => screen.getByRole("status").textContent;
const now = () => read(UCL, localStorage.getItem(KEY) ?? "")!;
const table = () => screen.getByRole("region", { name: "League table" });
const rows = () => within(table()).getAllByRole("listitem");
const row = (name: string) => rows().find(({ textContent }) => textContent!.includes(name))!;
const names = () => rows().map(({ dataset }) => UCL.teams[Number(dataset.team)]!.name);
const tie = (title: string) => screen.getAllByRole("group", { name: new RegExp(`^${title}, `) }).at(-1)!;
/** Where the first place's club is by the order, by name. */
const nameAt = (place: number) => UCL.teams[now().order[place]!]!.name;

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

describe("the bracket", () => {
  it("has every tie in the list, and names the ones nobody has decided", () => {
    open(<UclPage />, "/ucl");
    const all = screen.getByRole("region", { name: "Every tie" });
    expect(within(all).getAllByRole("group")).toHaveLength(23);
    expect(
      within(tie("Final"))
        .getAllByRole("button")
        .map(({ textContent }) => textContent),
    ).toEqual(["Winner of semi-final 1", "Winner of semi-final 2"]);
    for (const side of within(tie("Final")).getAllByRole("button")) expect(side).toBeDisabled();
    expect(within(tie("Play-off 1")).getByText("9th v 24th")).toBeInTheDocument();
    expect(within(tie("Final")).getByText("5 June, Madrid")).toBeInTheDocument();
  });

  it("keeps the keyboard on the club that was picked, and says who goes through", async () => {
    const { user } = open(<UclPage />, "/ucl");
    const [club] = within(tie("Play-off 1")).getAllByRole("button") as [HTMLElement];
    club.focus();
    await user.keyboard("{Enter}");
    expect(club).toHaveFocus();
    expect(club).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByText(/ go through$/)).toBeInTheDocument();
  });

  it("clears the later picks a changed winner hung under, says how many, and gives them back", async () => {
    localStorage.setItem(KEY, complete);
    const { user } = open(<UclPage />, "/ucl");
    const champion = play(UCL, now()).final!.winner!;
    const [first] = UCL.ties.filter(({ id, round }) => round === "r16" && play(UCL, now())[id]!.winner === champion);
    const loser = within(tie(`Last 16, tie ${first!.id.split("-")[1]}`)).getByRole("button", { pressed: false });
    await user.click(loser);
    // The quarter-final, the semi-final and the final.
    expect(status()).toBe("That cleared 3 picks that no longer hold.");
    expect(screen.getByRole("heading", { level: 2, name: "Who wins in Madrid?" })).toBeInTheDocument();
    await user.click(within(screen.getByRole("status").parentElement!).getByRole("button", { name: "Undo" }));
    expect(localStorage.getItem(KEY)).toBe(complete);
  });

  it("can be picked in the circle, one ring in with every click", () => {
    open(<UclPage />, "/ucl");
    const circle = screen.getByRole("img", { name: /^The bracket as a circle/ });
    const disc = (ring: number) => circle.querySelector(`[data-ring="${ring}"][data-team="0"]`);
    expect(disc(1)).toBeNull();
    fireEvent.click(disc(0)!);
    // A last 16 without its other club has nobody to beat.
    expect(play(UCL, now())["r16-1"]!.teams[1]).toBeNull();
    expect(Object.values(play(UCL, now())).some(({ round, winner }) => round === "r16" && winner === 0)).toBe(true);
    expect(disc(1)).not.toBeNull();
  });

  it("lights a club up wherever it plays while it is pointed at", () => {
    localStorage.setItem(KEY, complete);
    open(<UclPage />, "/ucl");
    const { winner: champion } = play(UCL, now()).final!;
    const circle = screen.getByRole("img", { name: /^The bracket as a circle/ });
    const lit = () => circle.querySelectorAll("g[data-lit]").length;
    expect(lit()).toBe(0);
    const [first] = document.querySelectorAll(`button[data-team="${champion}"]`);
    fireEvent.pointerOver(first!);
    expect(lit()).toBe(3);
    expect(circle.querySelectorAll("path[data-lit]").length).toBeGreaterThan(2);
    fireEvent.pointerOver(screen.getByRole("heading", { name: "Every tie" }));
    expect(lit()).toBe(0);
    fireEvent.focus(first!);
    expect(lit()).toBe(3);
  });

  it("goes from round to round by its buttons, with the open one marked", async () => {
    const { user } = open(<UclPage />, "/ucl");
    const rounds = screen.getByRole("navigation", { name: "Rounds" });
    const current = () =>
      within(rounds)
        .getAllByRole("button", { current: "step" })
        .map((one) => one.textContent);
    expect(current()).toEqual(["Play-offs"]);
    await user.click(within(rounds).getByRole("button", { name: "Semi-finals" }));
    expect(current()).toEqual(["Semi-finals"]);
    expect(document.querySelectorAll("section[data-current]")).toHaveLength(1);
  });
});

describe("the league table", () => {
  const openTable = async () => {
    const opened = open(<UclPage />, "/ucl");
    await opened.user.click(button("Open the league table"));
    return opened;
  };

  it("has 36 clubs, each with its country, in the three parts that decide who plays on", async () => {
    await openTable();
    expect(rows()).toHaveLength(36);
    expect(within(table()).getByRole("heading", { name: "League table" })).toHaveFocus();
    const zones = rows().map(({ dataset }) => dataset.zone);
    expect(zones.filter((zone) => zone === "through")).toHaveLength(8);
    expect(zones.filter((zone) => zone === "play-off")).toHaveLength(16);
    expect(zones.filter((zone) => zone === "out")).toHaveLength(12);
    expect(rows().flatMap(({ dataset }) => dataset.says ?? [])).toEqual([
      "1 to 8: straight to the last 16",
      "9 to 24: the play-offs",
      "25 to 36: out",
    ]);
    expect(row("Arsenal")).toHaveTextContent("England");
  });

  it("opens where the band says, and closes again", async () => {
    const { user } = open(<UclPage />, "/ucl");
    await user.click(button("9 to 24: the play-offs. Open the table there"));
    expect(rows()).toHaveLength(36);
    await user.click(button("Done"));
    expect(screen.queryByRole("region", { name: "League table" })).toBeNull();
    // The button that closed it is gone.
    expect(document.querySelector("[data-result]")).toHaveFocus();
    await user.keyboard("l");
    expect(rows()).toHaveLength(36);
  });

  it("moves a club by its arrows, with the keyboard still on them", async () => {
    const { user } = await openTable();
    const [first, second] = names();
    const up = within(row(second!)).getByRole("button", { name: /up$/ });
    up.focus();
    await user.keyboard("{Enter}");
    expect(names().slice(0, 2)).toEqual([second, first]);
    expect(document.activeElement).toBe(up);
    expect(screen.getByText(/, now 1st$/)).toBeInTheDocument();
    // There is no place above the first.
    await user.keyboard("{Enter}");
    expect(names().slice(0, 2)).toEqual([second, first]);
    expect(up).toHaveAttribute("aria-disabled", "true");
  });

  it("moves a club to the place that is typed, and into the table when that is off its end", async () => {
    const { user } = await openTable();
    const [club] = names() as [string];
    const place = () => within(row(club)).getByRole("button", { name: /Type another place$/ });
    const typing = () => within(table()).getByRole("spinbutton");
    await user.click(place());
    expect(typing()).toHaveFocus();
    await user.keyboard("12{Enter}");
    expect(nameAt(11)).toBe(club);
    await user.click(place());
    await user.keyboard("{Escape}");
    expect(within(table()).queryByRole("spinbutton")).toBeNull();
    expect(nameAt(11)).toBe(club);
    await user.click(place());
    await user.keyboard("400{Enter}");
    expect(nameAt(35)).toBe(club);
    await user.click(place());
    await user.clear(typing());
    await user.keyboard("{Enter}");
    expect(nameAt(35)).toBe(club);
  });

  it("moves a club with the arrow keys from anywhere in its row, but not from the field", async () => {
    const { user } = await openTable();
    const club = names()[0]!;
    within(row(club))
      .getByRole("button", { name: `Move ${club} up` })
      .focus();
    await user.keyboard("{ArrowUp}");
    expect(names()[0]).toBe(club);
    await user.keyboard("{ArrowDown}{ArrowDown}{ArrowUp}");
    expect(names()[1]).toBe(club);
    expect(row(club)).toContainElement(document.activeElement as HTMLElement);
    await user.click(within(row(club)).getByRole("button", { name: /Type another place$/ }));
    await user.keyboard("{ArrowDown}");
    expect(names()[1]).toBe(club);
  });

  describe("dragging", () => {
    const at = (y: number) => ({ clientX: 100, clientY: y, button: 0, bubbles: true });
    const pointer = (type: string, y: number, buttons = 1) =>
      fireEvent(window, Object.assign(new Event(type), { clientX: 100, clientY: y, buttons }));

    /** Rows of 40 pixels, one under the other. */
    const layOut = () =>
      vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
        const place = Number((this as HTMLElement).dataset.place ?? 0);
        const top = place * 40;
        return { left: 0, top, width: 200, height: 40, right: 200, bottom: top + 40 } as DOMRect;
      });
    const grip = (name: string) => row(name).querySelector('[title="Drag to move"]')!;

    it("shows what letting go would do, and does it only then", async () => {
      await openTable();
      layOut();
      const [first, second, third] = names() as [string, string, string];
      fireEvent.pointerDown(grip(first), at(20));
      pointer("pointermove", 100);
      expect(names().slice(0, 3)).toEqual([second, third, first]);
      expect(localStorage.getItem(KEY)).toBeNull();
      pointer("pointerup", 100);
      expect(nameAt(2)).toBe(first);
    });

    it("puts the club back on Escape, and does nothing for a tap", async () => {
      await openTable();
      layOut();
      const before = names();
      fireEvent.pointerDown(grip(before[0]!), at(20));
      pointer("pointermove", 22);
      pointer("pointerup", 22);
      expect(names()).toEqual(before);
      fireEvent.pointerDown(grip(before[0]!), at(20));
      pointer("pointermove", 180);
      expect(names()).not.toEqual(before);
      fireEvent.keyDown(window, { key: "Escape" });
      expect(names()).toEqual(before);
      pointer("pointerup", 180);
      expect(localStorage.getItem(KEY)).toBeNull();
    });

    it.each([
      ["the window is left", () => fireEvent.blur(window)],
      ["the pointer comes back with nothing pressed", () => pointer("pointermove", 180, 0)],
    ])("puts the club back when %s", async (_, leave) => {
      await openTable();
      layOut();
      const before = names();
      fireEvent.pointerDown(grip(before[0]!), at(20));
      pointer("pointermove", 100);
      expect(names()).not.toEqual(before);
      leave();
      expect(names()).toEqual(before);
      pointer("pointerup", 100);
      expect(localStorage.getItem(KEY)).toBeNull();
    });
  });
});
