/**
 * What the old Arcade left in this browser, recorded from frontend/arcade.html,
 * is read the same, and what the new one writes is what the old one would.
 */
import { describe, expect, it } from "vitest";
import { clearAllBests, readAllBests, readBest, readMuted, writeBest, writeMuted } from "@/games/scores.ts";
import recorded from "./arcade.json";

const keep = (storage: Record<string, string>) => {
  for (const [key, value] of Object.entries(storage)) localStorage.setItem(key, value);
};
const stored = () => Object.fromEntries(Object.entries(localStorage).sort());
const sorted = (storage: Record<string, string>) => Object.fromEntries(Object.entries(storage).sort());

describe("the old Arcade's storage", () => {
  it("is empty on a first visit, which reads as no scores and sound on", () => {
    keep(recorded.firstVisit);
    expect(readAllBests()).toEqual({});
    expect(readMuted()).toBe(false);
  });

  it("reads the bests the old page kept, the one a run left mid-way included", () => {
    keep(recorded.leftMidRun.storage);
    expect(readBest("tetris")).toBe(recorded.tetrisOver.score);
    expect(readBest("stack")).toBe(recorded.stackOver.score);
    expect(readAllBests()).toEqual({ "2048": 240, stack: 1, tetris: 224 });
  });

  it("writes a best as the old page did", () => {
    writeBest("tetris", recorded.tetrisOver.score);
    writeBest("stack", recorded.stackOver.score);
    writeBest("2048", recorded.leftMidRun.score);
    expect(stored()).toEqual(sorted(recorded.leftMidRun.storage));
  });

  it("reads and writes the sound setting as the old page did", () => {
    keep(recorded.soundOff);
    expect(readMuted()).toBe(true);
    writeMuted(false);
    expect(stored()).toEqual(sorted(recorded.soundOn));
    writeMuted(true);
    expect(stored()).toEqual(sorted(recorded.soundOff));
  });

  it("clears the scores and leaves the sound setting, as the old page did", () => {
    keep(recorded.soundOff);
    expect(Object.keys(clearAllBests())).toHaveLength(3);
    expect(stored()).toEqual(recorded.cleared);
  });
});
