import { afterEach, describe, expect, it, vi } from "vitest";
import { forgetHiddenNotes, hideNote, isNoteHidden, NOTES_KEY } from "@/lib/notes";

afterEach(() => forgetHiddenNotes());

/** A note that was hidden stays hidden: under the live page's key, a list of names and nothing else. */
describe("notes that stay hidden", () => {
  it("keeps the names of the hidden notes under the live page's key", () => {
    expect(NOTES_KEY).toBe("hunter.notes.dismissed");
    expect(isNoteHidden("resumes")).toBe(false);
    hideNote("resumes");
    hideNote("resumes");
    expect(JSON.parse(localStorage.getItem(NOTES_KEY) ?? "null")).toEqual(["resumes"]);
    forgetHiddenNotes();
    // Another visit reads it back.
    expect(isNoteHidden("resumes")).toBe(true);
    expect(isNoteHidden("searches")).toBe(false);
  });

  it("adds to what the live page hid, and ignores what is not a name", () => {
    localStorage.setItem(NOTES_KEY, JSON.stringify(["searches", 4, null]));
    hideNote("resumes");
    expect(JSON.parse(localStorage.getItem(NOTES_KEY) ?? "null")).toEqual(["searches", "resumes"]);
    localStorage.setItem(NOTES_KEY, "{not json");
    expect(isNoteHidden("searches")).toBe(false);
  });

  it("stays hidden for the visit when storage is blocked", () => {
    vi.spyOn(Storage.prototype, "getItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("blocked", "SecurityError");
    });
    expect(isNoteHidden("resumes")).toBe(false);
    expect(() => hideNote("resumes")).not.toThrow();
    expect(isNoteHidden("resumes")).toBe(true);
  });
});
