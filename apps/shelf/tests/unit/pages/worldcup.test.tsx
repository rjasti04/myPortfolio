import { fireEvent, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { WorldCupPage } from "@/apps/worldcup/WorldCupPage.tsx";
import { fill, play, read, start, write } from "@/engines/bracket/bracket.ts";
import { LETTERS, WORLD_CUP } from "@/engines/bracket/worldcup.ts";
import { open } from "./open.tsx";

const KEY = "predictor-state";
const complete = write(WORLD_CUP, fill(WORLD_CUP, start(WORLD_CUP)));

let isPhone = false;
beforeEach(() => {
  isPhone = false;
  const other = window.matchMedia;
  window.matchMedia = (query) =>
    query.includes("640px")
      ? { ...other(query), matches: isPhone, addEventListener() {}, removeEventListener() {} }
      : other(query);
  Element.prototype.scrollIntoView = vi.fn();
});

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const status = () => screen.getByRole("status").textContent;
const now = () => read(WORLD_CUP, localStorage.getItem(KEY) ?? "")!;
const team = (index: number) => WORLD_CUP.teams[index]!;
const group = (letter: string) => screen.getByRole("region", { name: `Group ${letter}` });
const inOrder = (letter: string) =>
  within(group(letter))
    .getAllByRole("listitem")
    .map((item) => item.querySelector("img")!.getAttribute("src"));
const pairOf = (title: string) => within(screen.getAllByRole("group", { name: title }).at(-1)!).getAllByRole("button");
const heading = () => screen.getAllByRole("heading", { level: 2 })[0]!.textContent;

describe("the pyramid", () => {
  it("has the 32 matches as pairs of flags, with every flag from this site", () => {
    open(<WorldCupPage />, "/worldcup");
    expect(screen.getAllByRole("group", { name: /^Last 32, match \d+$/ })).toHaveLength(16);
    expect(screen.getAllByRole("group", { name: /^Last 16, match \d+$/ })).toHaveLength(8);
    expect(screen.getAllByRole("group", { name: /^Quarter-final \d$/ })).toHaveLength(4);
    expect(screen.getAllByRole("group", { name: /^Semi-final \d$/ })).toHaveLength(2);
    expect(screen.getAllByRole("group", { name: /^(Final|Third place)$/ })).toHaveLength(2);
    const sources = [...document.querySelectorAll("img")].map((flag) => flag.getAttribute("src")!);
    expect(new Set(sources).size).toBe(48);
    for (const source of sources) expect(source).toMatch(/^(data:image\/svg\+xml,|\/src\/assets\/flags\/)/);
  });

  it("sends a flag up a row, and says where an empty place comes from", async () => {
    const { user } = open(<WorldCupPage />, "/worldcup");
    const [above] = pairOf("Last 16, match 1") as [HTMLElement];
    expect(above).toBeDisabled();
    expect(above).toHaveAccessibleName("Winner of last 32, match 1");
    // The two who can still get there.
    expect(above).toHaveTextContent("1 of 2");
    expect(above.querySelectorAll("img")).toHaveLength(2);
    expect(pairOf("Final")[0]).toHaveTextContent("1 of 16");
    const [first] = pairOf("Last 32, match 1") as [HTMLElement];
    first.focus();
    await user.keyboard("{Enter}");
    expect(first).toHaveFocus();
    expect(first).toHaveAttribute("aria-pressed", "true");
    const [filled] = pairOf("Last 16, match 1") as [HTMLElement];
    expect(filled).toBeEnabled();
    expect(first).toHaveAccessibleName("South Africa, RSA");
    expect(filled).toHaveAccessibleName("South Africa, RSA");
    expect(screen.getByText("9 of 40 decided")).toBeInTheDocument();
  });

  it("names the champion, whom they beat, and who came second and third", () => {
    localStorage.setItem(KEY, complete);
    open(<WorldCupPage />, "/worldcup");
    const matches = play(WORLD_CUP, now());
    const { winner, teams } = matches.final!;
    expect(heading()).toBe(`${team(winner!).name} are world champions`);
    expect(screen.getByText("Bracket complete, 40 of 40")).toBeInTheDocument();
    const beaten = within(screen.getByRole("region", { name: "Who they beat" })).getAllByRole("listitem");
    expect(beaten.map((item) => item.lastElementChild!.textContent)).toEqual([
      "Last 32",
      "Last 16",
      "Quarter-final",
      "Semi-final",
      "Final",
    ]);
    const second = team(teams.find((team) => team !== winner)!);
    const third = team(matches["third-place"]!.winner!);
    const podium = within(screen.getByRole("list", { name: "Second and third" })).getAllByRole("listitem");
    expect(podium.map((item) => item.textContent!.trim())).toEqual([
      `2nd  ${second.short ?? second.name}`,
      `3rd  ${third.short ?? third.name}`,
    ]);
  });

  it("marks the champion's way up, and that of a team that is pointed at", () => {
    localStorage.setItem(KEY, complete);
    open(<WorldCupPage />, "/worldcup");
    const ways = () => document.querySelectorAll("path[data-way]").length;
    expect(document.querySelectorAll("main svg path[d^=M]").length).toBeGreaterThanOrEqual(30);
    expect(ways()).toBe(4);
    const { teams, winner } = play(WORLD_CUP, now()).final!;
    const second = teams.find((team) => team !== winner)!;
    const [flag] = document.querySelectorAll(`button[data-team="${second}"]`);
    fireEvent.pointerOver(flag!);
    expect(ways()).toBe(8);
    expect(document.querySelectorAll("button[data-lit]")).toHaveLength(5);
    fireEvent.pointerOver(screen.getByRole("heading", { name: "The groups" }));
    expect(ways()).toBe(4);
    fireEvent.focus(flag!);
    expect(ways()).toBe(8);
  });
});

describe("the groups", () => {
  it("has twelve of four, with who goes through and who is out", () => {
    open(<WorldCupPage />, "/worldcup");
    for (const letter of LETTERS) expect(within(group(letter)).getAllByRole("listitem")).toHaveLength(4);
    expect(button("South Africa, 2nd, goes through. Move up")).toBeInTheDocument();
    expect(button("South Korea, 3rd, goes through as a third place. Move up")).toBeInTheDocument();
    expect(button("Czechia, 4th, is out. Move up")).toBeInTheDocument();
    expect(button("Norway, 3rd, is out. Move up")).toBeInTheDocument();
  });

  it("moves a team up when it is pressed, and either way by the arrow keys, which stay on it", async () => {
    const { user } = open(<WorldCupPage />, "/worldcup");
    const [first, second, third, fourth] = inOrder("A");
    await user.click(button(/^South Africa, 2nd/));
    expect(inOrder("A")).toEqual([second, first, third, fourth]);
    const flag = button(/^South Africa, 1st/);
    expect(flag).toHaveFocus();
    await user.keyboard("{ArrowRight}{ArrowDown}");
    expect(inOrder("A")).toEqual([first, third, second, fourth]);
    expect(button(/^South Africa, 3rd/)).toHaveFocus();
    await user.keyboard("{ArrowLeft}{ArrowUp}{ArrowUp}");
    expect(inOrder("A")).toEqual([second, first, third, fourth]);
    expect(screen.getByText("South Africa, now 1st")).toBeInTheDocument();
  });

  it("drags a flag along its group and nowhere else, and does not press it as well", async () => {
    open(<WorldCupPage />, "/worldcup");
    vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
      const left = Number((this as HTMLElement).dataset.place ?? 0) * 100;
      return { left, top: 0, width: 100, height: 60, right: left + 100, bottom: 60 } as DOMRect;
    });
    const pointer = (type: string, x: number) =>
      fireEvent(window, Object.assign(new Event(type), { clientX: x, clientY: 30, buttons: 1 }));
    const flag = button(/^Czechia, 4th/);
    const before = inOrder("A");
    fireEvent.pointerDown(flag, { clientX: 350, clientY: 30, button: 0 });
    pointer("pointermove", 1050);
    expect(inOrder("A")).toEqual(before);
    pointer("pointermove", 160);
    expect(button(/^Czechia, 2nd/)).toBeInTheDocument();
    expect(localStorage.getItem(KEY)).toBeNull();
    pointer("pointerup", 160);
    // The browser's click at the end of the drag.
    fireEvent.click(button(/^Czechia, 2nd/));
    expect(
      now()
        .order.slice(0, 4)
        .map((index) => team(index).code),
    ).toEqual(["MEX", "CZE", "RSA", "KOR"]);
  });

  it("lets eight third places through, and says so to a ninth", async () => {
    const { user } = open(<WorldCupPage />, "/worldcup");
    const third = (letter: string) => button(`Third place of group ${letter} goes through`);
    expect(third("I")).toHaveAttribute("aria-pressed", "false");
    await user.click(third("I"));
    expect(third("I")).toHaveAttribute("aria-pressed", "false");
    expect(status()).toBe("Eight third places go through. Take one out first.");
    await user.click(third("A"));
    expect(third("A")).toHaveFocus();
    expect(screen.getByText(/7 of 8 third places go through/)).toBeInTheDocument();
    await user.click(third("I"));
    expect(now().thirds).toEqual([1, 2, 3, 4, 5, 6, 7, 8]);
  });

  it("asks for the eight when fewer go through", async () => {
    localStorage.setItem(KEY, complete);
    const { user } = open(<WorldCupPage />, "/worldcup");
    const [on] = screen.getAllByRole("button", { name: /^Third place of group/, pressed: true });
    await user.click(on!);
    expect(status()).toMatch(/^That cleared .+ that no longer holds?\.$/);
    expect(now().thirds).toHaveLength(7);
  });
});

describe("on a phone", () => {
  beforeEach(() => {
    isPhone = true;
  });
  const step = () =>
    within(screen.getByRole("navigation", { name: "Rounds" })).getByRole("button", { current: "step" });
  const go = () => screen.getAllByRole("button", { name: /: (Go through|Win the cup|Finish third)$/ });

  it("starts with the groups, and goes on to the third places and the last 32", async () => {
    const { user } = open(<WorldCupPage />, "/worldcup");
    expect(step()).toHaveTextContent("Groups");
    expect(heading()).toBe("Put the groups in order");
    await user.click(button("Move Czechia up"));
    expect(button("Move Czechia up")).toHaveFocus();
    await user.keyboard("{ArrowUp}{ArrowDown}");
    expect(button("Move Czechia up")).toHaveFocus();
    expect(
      now()
        .order.slice(0, 4)
        .map((index) => team(index).code),
    ).toEqual(["MEX", "RSA", "CZE", "KOR"]);
    await user.click(button("On to the third places"));
    expect(heading()).toBe("Which eight go through?");
    const boxes = screen.getAllByRole<HTMLInputElement>("checkbox");
    expect(boxes).toHaveLength(12);
    expect(boxes.filter(({ checked }) => checked)).toHaveLength(8);
    expect(screen.getByRole("checkbox", { name: /^Czechia/ })).toBeChecked();
    await user.click(screen.getByRole("checkbox", { name: /^Norway/ }));
    expect(status()).toBe("Eight third places go through. Take one out first.");
    await user.click(button("On to the last 32"));
    expect(step()).toHaveTextContent("Last 32");
    expect(heading()).toBe("South Africa or Switzerland?");
  });

  it("asks one match after the other, with who waits and how each side came here", async () => {
    const { user } = open(<WorldCupPage />, "/worldcup");
    await user.click(
      within(screen.getByRole("navigation", { name: "Rounds" })).getByRole("button", { name: "Last 32" }),
    );
    expect(screen.getByText("The winner goes on to the last 16.")).toBeInTheDocument();
    expect(
      within(screen.getByRole("list", { name: "How Switzerland got here" })).getByText("Second"),
    ).toBeInTheDocument();
    await user.click(button("Switzerland: Go through"));
    expect(heading()).toBe("Germany or South Korea?");
    // The pressed button left with its match.
    expect(screen.getByRole("heading", { name: "Germany or South Korea?" })).toHaveFocus();
    expect(screen.getByText(/^The winner meets/)).toHaveTextContent("The winner meets Switzerland in the last 16.");
    const notes = screen.getAllByRole("group").map((one) => one.getAttribute("aria-label")!.split(", ").at(-1));
    expect(notes.slice(0, 4)).toEqual(["Decided", "Picking now", "Next", "To come"]);
  });

  it("goes on by itself to the next round, and ends at the pyramid", async () => {
    const { user } = open(<WorldCupPage />, "/worldcup");
    await user.click(
      within(screen.getByRole("navigation", { name: "Rounds" })).getByRole("button", { name: "Last 32" }),
    );
    const seen: string[] = [];
    for (let match = 0; match < 32; match += 1) {
      const name = step().textContent!;
      if (seen.at(-1) !== name) seen.push(name);
      await user.click(go()[match % 2]!);
    }
    expect(seen).toEqual(["Last 32", "Last 16", "Quarters", "Semis", "Final"]);
    expect(step()).toHaveTextContent("Pyramid");
    expect(heading()).toMatch(/ are world champions$/);
    expect(screen.getByRole("heading", { name: / are world champions$/ })).toHaveFocus();
    // Here it only shows what was picked.
    expect(screen.getAllByRole("group", { name: /^Last 32/ })).toHaveLength(16);
    expect(document.querySelector("button[data-look]")).toBeNull();
    expect(button("Share my bracket")).toBeInTheDocument();
  });

  it("opens a finished bracket at its end, and lets every match be picked again", async () => {
    localStorage.setItem(KEY, complete);
    const { user } = open(<WorldCupPage />, "/worldcup");
    expect(step()).toHaveTextContent("Pyramid");
    await user.click(
      within(screen.getByRole("navigation", { name: "Rounds" })).getByRole("button", { name: /^Final/ }),
    );
    expect(screen.getByText("Every match is decided. Tap the other team to change your mind.")).toBeInTheDocument();
    const before = play(WORLD_CUP, now()).final!;
    const other = within(screen.getByRole("group", { name: "Final, Decided" })).getByRole("button", { pressed: false });
    await user.click(other);
    expect(play(WORLD_CUP, now()).final!.winner).toBe(before.teams.find((index) => index !== before.winner));
  });

  it("says what has to come first in a round without teams", async () => {
    const { user } = open(<WorldCupPage />, "/worldcup");
    await user.click(within(screen.getByRole("navigation", { name: "Rounds" })).getByRole("button", { name: "Semis" }));
    expect(screen.getByText(/^Decide the round before this one first/)).toBeInTheDocument();
  });
});
