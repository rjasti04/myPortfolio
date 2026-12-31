/** What both predictors do alike: keep, share, undo, fill and clear a bracket (R2, R3, R12). */
import { cleanup, fireEvent, screen, within } from "@testing-library/react";
import { readFileSync } from "node:fs";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { UclPage } from "@/apps/ucl/UclPage.tsx";
import { WorldCupPage } from "@/apps/worldcup/WorldCupPage.tsx";
import { decided, fill, play, read, start, write, type Tournament } from "@/engines/bracket/bracket.ts";
import { UCL } from "@/engines/bracket/ucl.ts";
import { WORLD_CUP } from "@/engines/bracket/worldcup.ts";
import { address, open } from "./open.tsx";

interface Recorded {
  /** One bracket kept and another one opened by its link, with what the live page then kept. */
  shared: { mine: string; link: string; storage: Record<string, string>; address: string };
}

const recorded = JSON.parse(readFileSync("tests/carry-over/bracket.json", "utf8")) as Record<string, Recorded>;

const button = (name: string | RegExp) => screen.getByRole("button", { name });
const status = () => screen.getByRole("status").textContent;
const note = () => within(screen.getByRole("status").parentElement!);

beforeEach(() => {
  Element.prototype.scrollIntoView = vi.fn();
});

describe.each([
  { path: "/ucl", key: "ucl-predictor-state", page: <UclPage />, tournament: UCL as Tournament, first: "Atlético" },
  { path: "/worldcup", key: "predictor-state", page: <WorldCupPage />, tournament: WORLD_CUP, first: "Switzerland" },
])("$path", ({ path, key, page, tournament, first }) => {
  const { mine, link, storage } = recorded[path.slice(1)]!.shared;
  const linked = new URL(link).search;
  const untouched = write(tournament, start(tournament));
  const total = tournament.ties.length;
  const count = () => decided(read(tournament, localStorage.getItem(key) ?? "")!);
  /** One side of the first open tie, on its card. */
  const side = () =>
    within(screen.getByRole("region", { name: /Your bracket|Who goes through/ })).getByRole("button", {
      name: new RegExp(first),
    });

  it("opens the bracket kept in this browser, and keeps nothing before something changes", () => {
    localStorage.setItem(key, mine);
    open(page, path);
    expect(address()).toBe("#bracket");
    expect({ ...localStorage }).toEqual({ [key]: mine });
    const { winner } = play(tournament, read(tournament, mine)!).final!;
    const { name, short } = tournament.teams[winner!]!;
    expect(screen.getByRole("heading", { level: 2, name: new RegExp(`^${short ?? name}`) })).toBeInTheDocument();
  });

  it("opens a link as the live page did, with the visitor's own put aside", async () => {
    localStorage.setItem(key, mine);
    const { user } = open(page, path + linked);
    expect(address()).toBe("#bracket");
    const { theme: _, ...kept } = storage;
    expect({ ...localStorage }).toEqual(kept);
    await user.click(button("Restore my bracket"));
    expect(localStorage.getItem(key)).toBe(mine);
    expect(localStorage.getItem(`${key}:own`)).toBeFalsy();
    expect(screen.queryByRole("button", { name: "Restore my bracket" })).toBeNull();
    // The button is gone, and the keyboard is not sent back to the top of the page.
    expect(button("Share my bracket")).toHaveFocus();
    expect(status()).toBe("Your saved bracket is back.");
  });

  it("keeps a friend's bracket when asked to", async () => {
    localStorage.setItem(key, mine);
    const { user } = open(page, path + linked);
    await user.click(button("Keep this one"));
    expect(localStorage.getItem(key)).toBe(new URL(link).searchParams.get("s"));
    expect(localStorage.getItem(`${key}:own`)).toBeFalsy();
  });

  it("puts nothing aside for the link of the same bracket, or in the place of an untouched one", () => {
    localStorage.setItem(key, new URL(link).searchParams.get("s")!);
    open(page, path + linked);
    expect(screen.queryByRole("button", { name: "Restore my bracket" })).toBeNull();
    expect(localStorage.getItem(`${key}:own`)).toBeNull();
  });

  it("does not lose the visitor's own to an untouched bracket's link", () => {
    localStorage.setItem(key, untouched);
    open(page, path + linked);
    expect(localStorage.getItem(`${key}:own`)).toBeNull();
  });

  it("keeps the visitor's own over a second link", () => {
    localStorage.setItem(key, mine);
    open(page, path + linked);
    cleanup();
    open(page, `${path}?s=${write(tournament, fill(tournament, start(tournament)))}`);
    expect(localStorage.getItem(`${key}:own`)).toBe(mine);
  });

  it("says so when a link holds no bracket, and opens the visitor's own", () => {
    localStorage.setItem(key, mine);
    open(page, `${path}?s=nonsense`);
    expect(status()).toBe("That link does not hold a bracket, so this is your own.");
    expect(address()).toBe("#bracket");
    expect({ ...localStorage }).toEqual({ [key]: mine });
  });

  it("ignores a text it kept that is not a bracket", () => {
    localStorage.setItem(key, "<img src=x onerror=alert(1)>");
    open(page, path);
    expect(screen.getByRole("heading", { level: 2, name: /^Who wins/ })).toBeInTheDocument();
  });

  it("shares a link that opens the same bracket", async () => {
    localStorage.setItem(key, mine);
    const { user, copied } = open(page, path);
    await user.click(button("Share my bracket"));
    expect(copied).toEqual([`https://rjasti.com${path}?s=${mine}`]);
    expect(status()).toBe("Link to your bracket copied.");
  });

  it("puts the link in the address when it cannot be copied", async () => {
    localStorage.setItem(key, mine);
    const { user } = open(page, path);
    vi.spyOn(navigator.clipboard, "writeText").mockRejectedValue(new DOMException("no", "NotAllowedError"));
    await user.click(button("Share my bracket"));
    expect(window.location.href).toBe(`https://rjasti.com${path}?s=${mine}`);
    expect(status()).toBe("Couldn’t copy. The link is in the address bar now.");
  });

  it("decides the next tie, keeps it, and goes on to the one after it", async () => {
    const { user } = open(page, path);
    await user.click(side());
    expect(count()).toBe(1);
    expect(screen.queryByText("0 of")).toBeNull();
  });

  it("undoes and redoes, by button and by keyboard", async () => {
    const { user } = open(page, path);
    expect(button("Undo")).toHaveAttribute("aria-disabled", "true");
    await user.click(button("Undo"));
    expect(localStorage.getItem(key)).toBeNull();
    await user.click(side());
    const picked = localStorage.getItem(key);
    await user.click(button("Undo"));
    expect(localStorage.getItem(key)).toBe(untouched);
    await user.click(button("Do again"));
    expect(localStorage.getItem(key)).toBe(picked);
    for (const [keys, is] of [
      ["{Control>}z{/Control}", untouched],
      ["{Control>}{Shift>}z{/Shift}{/Control}", picked],
      ["u", untouched],
      ["r", picked],
      ["{Meta>}z{/Meta}", untouched],
      ["{Control>}y{/Control}", picked],
    ] as const) {
      await user.keyboard(keys);
      expect(localStorage.getItem(key), keys).toBe(is);
    }
  });

  it("fills the rest around what was picked, says how much, and takes it back", async () => {
    const { user } = open(page, path);
    await user.click(side());
    const picked = localStorage.getItem(key)!;
    const { id } = tournament.ties[0]!;
    await user.click(button("Fill the rest"));
    expect(count()).toBe(total);
    expect(status()).toMatch(new RegExp(`^Filled ${total - 1} (ties|matches) at random\\.$`));
    const filled = read(tournament, localStorage.getItem(key) ?? "")!;
    expect(filled.winners[id]).toBe(read(tournament, picked)!.winners[id]);
    await user.click(note().getByRole("button", { name: "Undo" }));
    expect(localStorage.getItem(key)).toBe(picked);
  });

  it("says that there is nothing left to fill", async () => {
    localStorage.setItem(key, write(tournament, fill(tournament, start(tournament))));
    const { user } = open(page, path);
    const before = { ...localStorage };
    await user.click(button("Fill the rest"));
    expect({ ...localStorage }).toEqual(before);
    expect(status()).toMatch(/^Every (tie|match) is decided\./);
  });

  it("starts over with one press, and with one more has everything back", async () => {
    localStorage.setItem(key, mine);
    const { user } = open(page, path + linked);
    const before = { ...localStorage };
    await user.click(button("Start over"));
    expect(localStorage.getItem(key)).toBe(untouched);
    expect(localStorage.getItem(`${key}:own`)).toBeFalsy();
    await user.click(note().getByRole("button", { name: "Undo" }));
    expect({ ...localStorage }).toEqual(before);
    expect(button("Restore my bracket")).toBeInTheDocument();
  });

  it("works where nothing can be kept, and leaves the link in the address", async () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("no", "SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("no", "SecurityError");
    });
    const { user } = open(page, path + linked);
    expect(window.location.search).toBe(linked);
    await user.click(button("Undo"));
    await user.click(button("Start over"));
    await user.click(side());
    expect(button("Undo")).toHaveAttribute("aria-disabled", "false");
  });

  it("explains itself at #about, and comes back to the bracket", async () => {
    const { user } = open(page, `${path}#about`);
    const sheet = screen.getByRole("dialog", { name: "How it works" });
    expect(within(sheet).getByRole("heading", { name: "How the format works" })).toBeInTheDocument();
    await user.click(within(sheet).getByRole("button", { name: /close/i }));
    expect(address()).toBe("#bracket");
  });

  it("says that a picture could not be drawn", async () => {
    vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(null);
    const { user } = open(page, path);
    await user.click(button("Save a picture"));
    expect(status()).toBe("This browser could not draw the picture.");
  });

  describe("confetti", () => {
    const rain = () => document.querySelectorAll("[data-confetti]").length;
    beforeEach(() => {
      const context = new Proxy({}, { get: () => () => {}, set: () => true });
      vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockReturnValue(context as never);
      document.querySelector("[data-confetti]")?.remove();
    });

    it("rains for a champion, over nothing a screen reader has to hear", async () => {
      const { user } = open(page, path);
      await user.click(button("Fill the rest"));
      expect(rain()).toBe(1);
      expect(document.querySelector("[data-confetti]")).toHaveAttribute("aria-hidden", "true");
      // No second one over the first, and none when nothing was left to fill.
      await user.click(button("Fill the rest"));
      expect(rain()).toBe(1);
    });

    it("stays away from a visitor who asked for less motion", async () => {
      const other = window.matchMedia;
      window.matchMedia = (query) => ({ ...other(query), matches: query.includes("reduced-motion") });
      const { user } = open(page, path);
      await user.click(button("Fill the rest"));
      expect(count()).toBe(total);
      expect(rain()).toBe(0);
    });

    it("does not rain for a champion that was only undone to", async () => {
      localStorage.setItem(key, mine);
      const { user } = open(page, path);
      await user.click(button("Start over"));
      await user.keyboard("u");
      expect(localStorage.getItem(key)).toBe(mine);
      expect(rain()).toBe(0);
    });
  });

  it("does not take Ctrl+Z from a field, or a letter typed into it", () => {
    localStorage.setItem(key, mine);
    open(page, path);
    fireEvent.click(button("Start over"));
    const field = document.body.appendChild(document.createElement("input"));
    field.focus();
    fireEvent.keyDown(field, { key: "z", ctrlKey: true });
    fireEvent.keyDown(field, { key: "u" });
    expect(localStorage.getItem(key)).toBe(untouched);
    field.remove();
  });
});
