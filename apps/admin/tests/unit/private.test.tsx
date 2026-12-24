/**
 * Nothing the page shows is written to web storage (R8): only the theme and the session are.
 * Every tab is opened, the window changed and the custom range applied, the theme switched.
 */
import { fireEvent, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { TAB_LABELS } from "@/domain/labels/shell";
import { todayIso, toIsoDate } from "@/domain/window";
import { adminRoutes } from "../answers";
import { heading, open, screen, settle } from "./page";

const ALLOWED = new Set(["theme", "rj_access_token", "rj_refresh_token"]);

describe("what is stored", () => {
  it("is the theme and the session, whatever is opened", async () => {
    const writes: string[] = [];
    const setItem = Storage.prototype.setItem;
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key: string, value: string) {
      writes.push(`${this === sessionStorage ? "session" : "local"}:${key}`);
      setItem.call(this, key, value);
    });

    const { user: person } = await open("/", adminRoutes());
    await heading("Overview");
    for (const name of Object.values(TAB_LABELS)) {
      await person.click(screen.getByRole("link", { name }));
      expect(await heading(name)).toBeVisible();
      await settle();
    }
    await person.click(screen.getByRole("link", { name: "Visitors" }));
    await heading("Visitors");
    const picker = screen.getByRole("group", { name: "Reporting window" });
    await person.click(within(picker).getByRole("button", { name: "90 days" }));
    await person.click(within(picker).getByRole("button", { name: "Custom" }));
    const dialog = await screen.findByRole("dialog");
    fireEvent.change(within(dialog).getByLabelText("From"), {
      target: { value: toIsoDate(new Date(Date.now() - 10 * 86_400_000)) },
    });
    fireEvent.change(within(dialog).getByLabelText("To"), { target: { value: todayIso() } });
    await person.click(within(dialog).getByRole("button", { name: "Apply" }));
    await person.click(screen.getByRole("button", { name: /^Use the (dark|light) theme$/ }));
    await settle();

    expect(writes.filter((write) => !ALLOWED.has(write.replace(/^local:/, "")))).toEqual([]);
    expect(writes).toContain("local:theme");
    expect(Object.keys(localStorage).filter((key) => !ALLOWED.has(key))).toEqual([]);
    expect(sessionStorage).toHaveLength(0);
    // Nor in the address: the window and the figures are not written there.
    expect(window.location.search + window.location.hash).toBe("");
  });
});
