/**
 * Theme's editor (R18), ported from `frontend/tests/admin-theme.test.js`: the site default
 * palette and mode read uncached from `GET /theme`, the colour check while typing with the old
 * page's message, a preview of only the colours that passed, Save publishing with
 * `PUT /admin/theme`, Reset to built-in after a question, the failures in the old page's
 * sentences, and a late answer after the session changed painting nothing.
 */
import { fireEvent, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { BUILT_IN_COLOURS } from "@/styles/site-palette";
import { tokenFor, user } from "../stand-in";
import { fromAnotherTab, heading, later, open, type Sent, screen, settle, status, waitFor } from "./page";

const SITE = "GET /theme";
const PRESETS = "GET /admin/theme/presets";
const PUT = "PUT /admin/theme";
const DELETE = "DELETE /admin/theme";
const OTHER_ID = "33333333-3333-4333-8333-333333333333";

const SAVED = {
  mode: "light",
  primary: "#0ea5e9",
  secondary: "#a855f7",
  accent: "#f59e0b",
  updated_at: "2026-10-27T10:00:00Z",
};

/** The theme routes as the server answers them: Save echoes the body with a time, Reset is a 204. */
const themeServer = (patch: Record<string, unknown> = {}) => ({
  [SITE]: SAVED,
  [PRESETS]: { items: [], limit: 24 },
  [PUT]: ({ json }: Sent) => ({ ...(json as object), updated_at: "2026-10-27T11:00:00Z" }),
  [DELETE]: () => new Response(null, { status: 204 }),
  ...patch,
});

async function theme(answers: Record<string, unknown> = themeServer()) {
  const view = await open("/theme", answers);
  await heading("Theme");
  await screen.findByRole("heading", { level: 2, name: /^Saved themes/ });
  return view;
}

const hex = (key: string) => document.getElementById(`admin-theme-${key}`) as HTMLInputElement;
const picker = (key: string) => document.getElementById(`admin-theme-${key}-picker`) as HTMLInputElement;
const errorOf = (input: HTMLElement) => document.getElementById(input.getAttribute("aria-describedby") ?? "");
const mode = () => screen.getByLabelText("Mode") as HTMLSelectElement;
const button = (name: string) => screen.getByRole("button", { name });
const preview = () => screen.getByRole("region", { name: "Preview" });
const shown = (key: string) => preview().style.getPropertyValue(`--preview-${key}`);
const type = (input: HTMLElement, value: string) => fireEvent.change(input, { target: { value } });
const writes = (sent: Sent[]) => sent.filter(({ route }) => /^(PUT|DELETE) \/admin\/theme$/.test(route));
const themeStatus = () =>
  screen.getAllByRole("status").find((node) => node.closest("form") && node.classList.contains("sr-only"));

describe("Theme", () => {
  it("reads GET /theme uncached and fills the form from it", async () => {
    // The stand-in is in place once `open` has started; the tab asks after it has loaded.
    const opening = open("/theme", themeServer());
    const spy = vi.spyOn(globalThis, "fetch");
    await opening;
    await heading("Theme");
    await waitFor(() => expect(hex("primary")).not.toBeNull());
    const asked = spy.mock.calls.find(([url]) => String(url).endsWith("/api/theme"));
    expect(asked?.[1]?.cache).toBe("no-store");

    expect(hex("primary")).toHaveValue("#0EA5E9");
    expect(hex("secondary")).toHaveValue("#A855F7");
    expect(hex("accent")).toHaveValue("#F59E0B");
    expect(picker("primary")).toHaveValue("#0ea5e9");
    expect(mode()).toHaveValue("light");
    expect(screen.getByRole("heading", { level: 2, name: /^Site default theme/ })).toHaveTextContent(/Saved /);
    expect(button("Reset to built-in")).toBeEnabled();
    expect(
      screen.getByText(
        "Visitors who have not chosen their own colours or light/dark mode see these. A visitor's own choice always wins.",
      ),
    ).toBeVisible();
  });

  it("starts from the built-in colours, with System and no Reset, when nothing is saved", async () => {
    await theme(themeServer({ [SITE]: { theme: null } }));
    expect(hex("primary")).toHaveValue(BUILT_IN_COLOURS.primary);
    expect(mode()).toHaveValue("");
    expect(screen.getByRole("heading", { level: 2, name: /^Site default theme/ })).toHaveTextContent("Built-in theme");
    expect(button("Reset to built-in")).toBeDisabled();
  });

  it("labels every control, and offers System, Light and Dark", async () => {
    await theme();
    expect([...mode().options].map((option) => [option.value, option.textContent])).toEqual([
      ["", "System"],
      ["light", "Light"],
      ["dark", "Dark"],
    ]);
    const colours = screen.getByRole("group", { name: "Colours" });
    for (const [key, label] of [
      ["primary", "Primary"],
      ["secondary", "Secondary"],
      ["accent", "Accent"],
    ] as const) {
      expect(within(colours).getByLabelText(label)).toBe(hex(key));
      expect(within(colours).getByLabelText(`${label} colour picker`)).toBe(picker(key));
      expect(hex(key)).toHaveAttribute("maxlength", "7");
    }
  });

  it("marks a bad colour while typing with the old page's message, and Save sends nothing", async () => {
    const { sent, user: person } = await theme();
    for (const bad of ["red", "#12345", "#1234567", "#12345g"]) {
      type(hex("secondary"), bad);
      expect(hex("secondary"), bad).toHaveAttribute("aria-invalid", "true");
      expect(errorOf(hex("secondary"))).toBeVisible();
      expect(errorOf(hex("secondary"))).toHaveTextContent("Enter # and six hex digits, for example #D88D31.");
    }

    await person.click(button("Save"));
    expect(await screen.findByText("Fix the highlighted colour before saving.")).toBeVisible();
    expect(hex("secondary")).toHaveFocus();
    expect(writes(sent)).toEqual([]);

    type(hex("secondary"), "#A855F7");
    expect(hex("secondary")).not.toHaveAttribute("aria-invalid");
    expect(errorOf(hex("secondary"))).not.toBeVisible();
  });

  it("previews only colours that pass, on the preview's own element", async () => {
    await theme();
    expect(shown("primary")).toBe("#0ea5e9");
    type(hex("primary"), "#C02645");
    expect(shown("primary")).toBe("#c02645");
    for (const bad of ["#12", "red;background:url(https://evil.example)", "#c0264"]) {
      type(hex("primary"), bad);
      expect(shown("primary"), bad).toBe("#c02645");
      expect(picker("primary")).toHaveValue("#c02645");
    }
    // Nothing above it is touched: not the page's tokens, nor any other element.
    expect(document.documentElement.getAttribute("style")).toBeNull();
    expect(document.body.getAttribute("style")).toBeNull();
    const painted = [...document.querySelectorAll("[style*='--']")].filter((node) => !node.hasAttribute("data-swatch"));
    expect(painted).toEqual([preview()]);
    expect(document.querySelector("style")).toBeNull();
  });

  it("keeps the picker and the hex field in step", async () => {
    await theme();
    fireEvent.change(picker("accent"), { target: { value: "#112233" } });
    expect(hex("accent")).toHaveValue("#112233");
    expect(shown("accent")).toBe("#112233");
    type(hex("accent"), "#445566");
    expect(picker("accent")).toHaveValue("#445566");
  });

  it("Save publishes with PUT /admin/theme: the mode and the lower-cased colours", async () => {
    const { sent, user: person } = await theme(themeServer({ [SITE]: { theme: null } }));
    await person.selectOptions(mode(), "dark");
    type(hex("primary"), "#C02645");
    await person.click(button("Save"));

    expect(await screen.findByText("Site theme saved.")).toBeVisible();
    const [put] = writes(sent);
    expect(put?.route).toBe(PUT);
    expect(put?.token).toBe(`Bearer ${tokenFor(user().id)}`);
    expect(put?.json).toEqual({ mode: "dark", primary: "#c02645", secondary: "#36c987", accent: "#9442d7" });
    // Published now, so there is something to reset; what was typed stays.
    expect(button("Reset to built-in")).toBeEnabled();
    expect(hex("primary")).toHaveValue("#C02645");
    expect(screen.getByRole("heading", { level: 2, name: /^Site default theme/ })).toHaveTextContent(/Saved /);
  });

  it("sends System as a null mode", async () => {
    const { sent, user: person } = await theme();
    await person.selectOptions(mode(), "");
    await person.click(button("Save"));
    await screen.findByText("Site theme saved.");
    expect((writes(sent)[0]?.json as { mode: unknown }).mode).toBeNull();
  });

  it("Randomize fills all three colours, clears the marks and waits for Save", async () => {
    const { sent, user: person } = await theme();
    type(hex("secondary"), "bad");
    await person.click(button("Randomize"));
    for (const key of ["primary", "secondary", "accent"]) {
      expect(hex(key).value).toMatch(/^#[0-9A-F]{6}$/);
      expect(picker(key)).toHaveValue(hex(key).value.toLowerCase());
      expect(hex(key)).not.toHaveAttribute("aria-invalid");
      expect(shown(key)).toBe(hex(key).value.toLowerCase());
    }
    expect(hex("primary")).not.toHaveValue("#0EA5E9");
    expect(themeStatus()).toHaveTextContent(/^Randomised colours: primary #[0-9A-F]{6}, secondary/);
    expect(writes(sent)).toEqual([]);
  });

  it("Reset asks first; on Cancel sends nothing and gives the focus back", async () => {
    const { sent, user: person } = await theme();
    await person.click(button("Reset to built-in"));
    const question = await screen.findByRole("alertdialog", { name: "Reset the site theme to built-in?" });
    expect(question).toHaveTextContent(
      "Visitors without their own theme go back to the shipped colours and their system's light or dark setting. Visitors who saved their own colours keep them.",
    );
    expect(writes(sent)).toEqual([]);
    await person.click(within(question).getByRole("button", { name: "Cancel" }));
    await settle();
    expect(writes(sent)).toEqual([]);
    expect(button("Reset to built-in")).toHaveFocus();
  });

  it("Reset sends DELETE after the question, and the form goes back to the built-in theme", async () => {
    const { sent, user: person } = await theme();
    await person.click(button("Reset to built-in"));
    const question = await screen.findByRole("alertdialog", { name: "Reset the site theme to built-in?" });
    await person.click(within(question).getByRole("button", { name: "Reset to built-in" }));

    expect(await screen.findByText("Site theme reset to built-in.")).toBeVisible();
    expect(writes(sent).map(({ route }) => route)).toEqual([DELETE]);
    expect(hex("primary")).toHaveValue(BUILT_IN_COLOURS.primary);
    expect(mode()).toHaveValue("");
    expect(button("Reset to built-in")).toBeDisabled();
    await waitFor(() => expect(button("Save")).toHaveFocus());
  });

  it("says why a rejected save failed, as text", async () => {
    const { user: person } = await theme(themeServer({ [PUT]: status(422, "<b>bad</b> colour") }));
    await person.click(button("Save"));
    expect(await screen.findByText("<b>bad</b> colour")).toBeVisible();
    expect(document.querySelector("main b, [role=status] b")).toBeNull();
  });

  it("says the old page's sentence, not a reason too long to be a sentence", async () => {
    const { user: person } = await theme(themeServer({ [PUT]: status(409, "x".repeat(201)) }));
    await person.click(button("Save"));
    expect(await screen.findByText("Could not save the theme. Try again.")).toBeVisible();
    expect(screen.queryByText("x".repeat(201))).toBeNull();
  });

  it("says the old page's sentence when a save or a reset fails without a reason", async () => {
    const { user: person } = await theme(
      themeServer({ [PUT]: status(422, [{ loc: ["body", "primary"], msg: "bad" }]), [DELETE]: status(500) }),
    );
    await person.click(button("Save"));
    expect(await screen.findByText("Could not save the theme. Try again.")).toBeVisible();

    await person.click(button("Reset to built-in"));
    await person.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Reset to built-in" }),
    );
    expect(await screen.findByText("Could not reset the theme. Try again.")).toBeVisible();
    await waitFor(() => expect(button("Reset to built-in")).toHaveFocus());
    expect(hex("primary")).toHaveValue("#0EA5E9");
  });

  it("takes a reset of a theme already gone as done", async () => {
    const { user: person } = await theme(themeServer({ [DELETE]: status(404, "Not found") }));
    await person.click(button("Reset to built-in"));
    await person.click(
      within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Reset to built-in" }),
    );
    expect(await screen.findByText("Site theme reset to built-in.")).toBeVisible();
  });

  it("hands a refused save back to the gate, and paints nothing of the tab after", async () => {
    // 403, not 401: a 401 would send the session off to renew the token first.
    const { user: person } = await theme(themeServer({ [PUT]: status(403) }));
    await person.click(button("Save"));
    expect(await heading("No access")).toBeVisible();
    await settle();
    expect(document.getElementById("admin-theme-primary")).toBeNull();
    expect(screen.queryByText("Could not save the theme. Try again.")).toBeNull();
  });

  it("shows a failure that asks again when the theme cannot be read, or reads wrong", async () => {
    let answer: unknown = status(500);
    const { user: person } = await open("/theme", themeServer({ [SITE]: () => answer }));
    await heading("Theme");
    expect(await screen.findByText("Could not load this panel.")).toBeVisible();
    expect(document.getElementById("admin-theme-primary")).toBeNull();

    answer = { ...SAVED, primary: "red" };
    await person.click(button("Retry"));
    await settle();
    expect(screen.getByText("Could not load this panel.")).toBeVisible();
    expect(document.getElementById("admin-theme-primary")).toBeNull();

    answer = SAVED;
    await person.click(button("Retry"));
    await waitFor(() => expect(hex("primary")).toHaveValue("#0EA5E9"));
  });

  it("never paints an answer that arrives after the session changed", async () => {
    const late = later<unknown>();
    let calls = 0;
    const other = user({ id: OTHER_ID, username: "other" });
    await open(
      "/theme",
      themeServer({
        [SITE]: () => (++calls === 1 ? late.answer : { ...SAVED, primary: "#123456" }),
        "GET /auth/me": ({ token }: Sent) =>
          token?.includes(btoa(JSON.stringify({ sub: OTHER_ID }))) ? other : user(),
      }),
    );
    await heading("Theme");
    localStorage.setItem("rj_access_token", tokenFor(OTHER_ID));
    fromAnotherTab("rj_access_token");
    expect(await screen.findByRole("button", { name: "Account menu for other" })).toBeVisible();
    await waitFor(() => expect(hex("primary")).toHaveValue("#123456"));

    late.give({ ...SAVED, primary: "#abcdef" });
    await settle();
    expect(hex("primary")).toHaveValue("#123456");
  });

  it("drops a save that comes back after the session changed", async () => {
    const slowSave = later<unknown>();
    const other = user({ id: OTHER_ID, username: "other" });
    const { user: person } = await theme(
      themeServer({
        [PUT]: () => slowSave.answer,
        "GET /auth/me": ({ token }: Sent) =>
          token?.includes(btoa(JSON.stringify({ sub: OTHER_ID }))) ? other : user(),
      }),
    );
    type(hex("primary"), "#C02645");
    await person.click(button("Save"));
    localStorage.setItem("rj_access_token", tokenFor(OTHER_ID));
    fromAnotherTab("rj_access_token");
    expect(await screen.findByRole("button", { name: "Account menu for other" })).toBeVisible();
    await waitFor(() => expect(hex("primary")).toHaveValue("#0EA5E9"));

    slowSave.give({ ...SAVED, primary: "#c02645" });
    await settle();
    expect(screen.queryByText("Site theme saved.")).toBeNull();
    expect(hex("primary")).toHaveValue("#0EA5E9");
  });
});
