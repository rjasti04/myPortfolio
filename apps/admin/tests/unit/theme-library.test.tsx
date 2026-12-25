/**
 * Saved themes (R19), ported from `frontend/tests/admin-theme.test.js` (its R15 to R20): the
 * list from `GET /admin/theme/presets` with its count against the server's limit of 24, the
 * marker on the one equal to the published default, "Save as theme" (names of 1 to 40
 * characters, a duplicate replaced only after a question), Load without publishing, Delete
 * after a question, a theme whose colours fail the check not drawn, the failures in the old
 * page's sentences, and a refusal handed to the gate.
 */
import { fireEvent, within } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { later, heading, open, type Sent, screen, settle, status, waitFor } from "./page";

const SITE = "GET /theme";
const LIST = "GET /admin/theme/presets";
const POST = "POST /admin/theme/presets";
const PUBLISH = "PUT /admin/theme";
const PAYLOAD = '<img src=x onerror="window.__pwned=1">';

const SAVED = {
  mode: "light",
  primary: "#0ea5e9",
  secondary: "#a855f7",
  accent: "#f59e0b",
  updated_at: "2026-10-27T10:00:00Z",
};

const preset = (id: string, name: string, patch: Record<string, unknown> = {}) => ({
  id,
  name,
  mode: "dark",
  primary: "#c02645",
  secondary: "#36c987",
  accent: "#9442d7",
  created_at: "2026-11-03T10:00:00Z",
  updated_at: "2026-11-03T10:00:00Z",
  ...patch,
});

// Ocean is SAVED exactly, so it is the live one.
const startingPresets = () => [
  preset("p-1", "Ocean", { mode: "light", primary: "#0ea5e9", secondary: "#a855f7", accent: "#f59e0b" }),
  preset("p-2", "Ember"),
  preset("p-3", "Moss", { mode: null, primary: "#2f855a" }),
];

/** The theme and preset routes over a list that saves, replaces and deletes as the server does. */
function libraryServer(initial = startingPresets(), patch: Record<string, unknown> = {}) {
  const box = { presets: initial };
  const answers: Record<string, unknown> = {
    [SITE]: SAVED,
    [LIST]: () => ({ items: box.presets, limit: 24 }),
    [PUBLISH]: ({ json }: Sent) => ({ ...(json as object), updated_at: "2026-10-27T11:00:00Z" }),
    "DELETE /admin/theme": () => new Response(null, { status: 204 }),
    [POST]: ({ json }: Sent) => {
      const created = { ...preset("p-new", ""), ...(json as object) };
      box.presets = [...box.presets, created];
      return Response.json(created, { status: 201 });
    },
  };
  for (const { id } of initial) {
    answers[`PUT /admin/theme/presets/${id}`] = ({ json }: Sent) => ({ ...preset(id, ""), ...(json as object) });
    answers[`DELETE /admin/theme/presets/${id}`] = () => {
      box.presets = box.presets.filter((item) => item.id !== id);
      return new Response(null, { status: 204 });
    };
  }
  return { box, answers: { ...answers, ...patch } };
}

async function library(answers: Record<string, unknown> = libraryServer().answers) {
  const view = await open("/theme", answers);
  await heading("Theme");
  await screen.findByRole("heading", { level: 2, name: /^Saved themes/ });
  return view;
}

const list = () => screen.getByRole("list", { name: "Saved themes" });
const rows = () => within(list()).queryAllByRole("listitem");
const names = () => rows().map((row) => row.querySelector("[title]")?.textContent);
const rowOf = (name: string) => {
  const row = rows().find((candidate) => candidate.querySelector("[title]")?.textContent === name);
  if (!row) throw new Error(`No saved theme named ${name}`);
  return row;
};
const loadOf = (name: string) => screen.getByRole("button", { name: `Load "${name}" into the editor` });
const deleteOf = (name: string) => screen.getByRole("button", { name: `Delete "${name}"` });
const panelTitle = () => screen.getByRole("heading", { level: 2, name: /^Saved themes/ });
const nameField = () => screen.getByLabelText("Theme name") as HTMLInputElement;
const saveAs = () => screen.getByRole("button", { name: "Save as theme" });
const hex = (key: string) => document.getElementById(`admin-theme-${key}`) as HTMLInputElement;
const swatches = (row: HTMLElement) =>
  [...row.querySelectorAll<HTMLElement>("[data-swatch]")].map((node) => node.style.getPropertyValue("--swatch"));
const isLive = (row: HTMLElement) => within(row).queryByText("Live") !== null;
/** The 409 the server answers for a name already saved: the id is beside the detail. */
const exists = (id: string, name: string) => () =>
  Response.json(
    { detail: `A saved theme named "${name}" already exists.`, code: "preset_exists", preset_id: id },
    { status: 409 },
  );
const to = (sent: Sent[], method: string) => sent.filter(({ route }) => route.startsWith(`${method} /admin/theme`));

describe("Saved themes", () => {
  it("lists each theme with its name, colours and mode, and the count against the limit", async () => {
    const { to: requests } = await library();
    await waitFor(() => expect(rows()).toHaveLength(3));
    const [get] = requests(LIST);
    expect(get?.token).toMatch(/^Bearer /);
    expect(panelTitle()).toHaveTextContent("Saved themes3 of 24");
    expect(names()).toEqual(["Ocean", "Ember", "Moss"]);

    const ember = rowOf("Ember");
    expect(swatches(ember)).toEqual(["#c02645", "#36c987", "#9442d7"]);
    expect(ember).toHaveTextContent("Dark");
    expect(ember).toHaveTextContent("Primary #c02645, secondary #36c987, accent #9442d7.");
    expect(rowOf("Ocean")).toHaveTextContent("Light");
    expect(rowOf("Moss")).toHaveTextContent("System");
  });

  it("marks only the theme equal to the published default as Live", async () => {
    await library();
    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(rows().filter(isLive)).toEqual([rowOf("Ocean")]);
  });

  it("marks Live again after the editor publishes a saved theme's palette", async () => {
    const { user } = await library();
    await user.click(await screen.findByRole("button", { name: 'Load "Ember" into the editor' }));
    await user.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Site theme saved.");
    await waitFor(() => expect(rows().filter(isLive)).toEqual([rowOf("Ember")]));
  });

  it("marks Live again after Reset to built-in", async () => {
    const presets = [
      ...startingPresets(),
      preset("p-4", "Built-in", { mode: null, primary: "#d88d31", secondary: "#36c987", accent: "#9442d7" }),
    ];
    const { user } = await library(libraryServer(presets).answers);
    await waitFor(() => expect(rows()).toHaveLength(4));
    expect(isLive(rowOf("Built-in"))).toBe(false);
    await user.click(screen.getByRole("button", { name: "Reset to built-in" }));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Reset to built-in" }));
    await waitFor(() => expect(rows().filter(isLive)).toEqual([rowOf("Built-in")]));
  });

  it("says so when there are none, and takes the limit the server sends", async () => {
    await library(libraryServer([], { [LIST]: { items: [] } }).answers);
    expect(await screen.findByText("No saved themes yet.")).toBeVisible();
    expect(panelTitle()).toHaveTextContent("Saved themes0 of 24");
  });

  it("does not draw a theme whose colours fail the check, and keeps names as text", async () => {
    const { container } = await library(
      libraryServer([
        preset("p-x", PAYLOAD),
        preset("p-bad", "Bad", { primary: "red;background:url(https://evil.example)" }),
      ]).answers,
    );
    await waitFor(() => expect(rows()).toHaveLength(1));
    expect(names()).toEqual([PAYLOAD]);
    expect(panelTitle()).toHaveTextContent("1 of 24");
    expect(container.querySelector("main img")).toBeNull();
    expect(container.innerHTML).not.toContain("evil.example");
    expect((window as { __pwned?: number }).__pwned).toBeUndefined();
  });

  it("shows a failure that asks again when the list cannot be read, and the editor still works", async () => {
    let isFailing = true;
    const { answers } = libraryServer();
    const working = answers[LIST] as () => unknown;
    const { to: requests, user } = await open("/theme", {
      ...answers,
      [LIST]: () => (isFailing ? status(500) : working()),
    });
    await heading("Theme");
    expect(await screen.findByText("Could not load this panel.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByText("Site theme saved.");
    expect(requests(PUBLISH)).toHaveLength(1);

    isFailing = false;
    await user.click(screen.getByRole("button", { name: "Retry" }));
    await waitFor(() => expect(rows()).toHaveLength(3));
  });

  it("hands a refused list back to the gate", async () => {
    await open("/theme", libraryServer(startingPresets(), { [LIST]: status(403) }).answers);
    expect(await heading("No access")).toBeVisible();
    expect(screen.queryByText("Saved themes")).toBeNull();
  });
});

describe("Save as theme", () => {
  it("is a form of its own, with a labelled name field of at most 40 characters", async () => {
    const { sent } = await library();
    expect(nameField()).toHaveAttribute("maxlength", "40");
    expect(nameField().form).not.toBe(hex("primary").form);
    // Enter in the name saves a theme, never publishes.
    fireEvent.change(nameField(), { target: { value: "Dusk" } });
    fireEvent.submit(nameField().form as HTMLFormElement);
    await screen.findByText('Saved "Dusk".');
    expect(to(sent, "PUT")).toEqual([]);
  });

  it("refuses an empty name in place, takes the focus there, and sends nothing", async () => {
    const { sent, user } = await library();
    await user.type(nameField(), "   ");
    await user.click(saveAs());
    expect(nameField()).toHaveFocus();
    expect(nameField()).toHaveAttribute("aria-invalid", "true");
    const error = document.getElementById(nameField().getAttribute("aria-describedby") ?? "");
    expect(error).toBeVisible();
    expect(error).toHaveTextContent("Enter a name for this theme.");
    expect(to(sent, "POST")).toEqual([]);

    await user.type(nameField(), "Dusk");
    expect(nameField()).not.toHaveAttribute("aria-invalid");
  });

  it("is held by a failing colour as Save is", async () => {
    const { sent, user } = await library();
    fireEvent.change(hex("accent"), { target: { value: "#12" } });
    await user.type(nameField(), "Dusk");
    await user.click(saveAs());
    expect(await screen.findByText("Fix the highlighted colour before saving.")).toBeVisible();
    expect(hex("accent")).toHaveFocus();
    expect(to(sent, "POST")).toEqual([]);
  });

  it("sends the name trimmed, the mode and the lower-cased colours, and adds it without asking again", async () => {
    const { sent, user } = await library();
    await waitFor(() => expect(rows()).toHaveLength(3));
    await user.selectOptions(screen.getByLabelText("Mode"), "dark");
    fireEvent.change(hex("primary"), { target: { value: "#ABCDEF" } });
    await user.type(nameField(), "  Dusk  ");
    const lists = sent.filter(({ route }) => route === LIST).length;
    await user.click(saveAs());

    expect(await screen.findByText('Saved "Dusk".')).toBeVisible();
    const [post] = to(sent, "POST");
    expect(post?.json).toEqual({
      name: "Dusk",
      mode: "dark",
      primary: "#abcdef",
      secondary: "#a855f7",
      accent: "#f59e0b",
    });
    expect(sent.filter(({ route }) => route === LIST)).toHaveLength(lists);
    expect(names()).toEqual(["Ocean", "Ember", "Moss", "Dusk"]);
    expect(panelTitle()).toHaveTextContent("4 of 24");
    expect(to(sent, "PUT")).toEqual([]);
    expect(nameField()).toHaveValue("");
  });

  it("asks before replacing one of the same name, then sends PUT to its id", async () => {
    const { sent, user } = await library(libraryServer(startingPresets(), { [POST]: exists("p-2", "Ember") }).answers);
    await waitFor(() => expect(rows()).toHaveLength(3));
    fireEvent.change(hex("primary"), { target: { value: "#112233" } });
    await user.type(nameField(), "Ember");
    await user.click(saveAs());

    const question = await screen.findByRole("alertdialog", { name: 'Replace "Ember"?' });
    expect(question).toHaveTextContent(
      "A saved theme already has this name. Replacing it keeps the name and takes the editor's mode and colours. The published site theme does not change.",
    );
    expect(to(sent, "PUT")).toEqual([]);
    await user.click(within(question).getByRole("button", { name: "Replace" }));

    expect(await screen.findByText('Replaced "Ember".')).toBeVisible();
    const [put] = to(sent, "PUT");
    expect(put?.route).toBe("PUT /admin/theme/presets/p-2");
    expect((put?.json as { primary: string }).primary).toBe("#112233");
    expect(rows()).toHaveLength(3);
    expect(swatches(rowOf("Ember"))[0]).toBe("#112233");
  });

  it("sends no PUT when the replace is cancelled, and goes back to the name", async () => {
    const { sent, user } = await library(libraryServer(startingPresets(), { [POST]: exists("p-2", "Ember") }).answers);
    await user.type(nameField(), "Ember");
    await user.click(saveAs());
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
    await settle();
    expect(to(sent, "PUT")).toEqual([]);
    await waitFor(() => expect(nameField()).toHaveFocus());
    expect(nameField()).toHaveValue("Ember");
  });

  it("says a full library in the server's words, as text, and asks nothing", async () => {
    const full = Response.json(
      { detail: "You can keep up to 24 saved themes. <b>Delete</b> one first.", code: "preset_limit" },
      { status: 409 },
    );
    const { sent, user } = await library(libraryServer(startingPresets(), { [POST]: full }).answers);
    await user.type(nameField(), "One too many");
    await user.click(saveAs());
    expect(await screen.findByText("You can keep up to 24 saved themes. <b>Delete</b> one first.")).toBeVisible();
    expect(screen.queryByRole("alertdialog")).toBeNull();
    expect(document.querySelector("b")).toBeNull();
    expect(to(sent, "PUT")).toEqual([]);
  });

  it("says when the one to replace was deleted meanwhile, and shows the list as it is", async () => {
    const { answers } = libraryServer(startingPresets(), { [POST]: exists("p-2", "Ember") });
    answers["PUT /admin/theme/presets/p-2"] = status(404, "Saved theme not found.");
    const { sent, user } = await library(answers);
    await user.type(nameField(), "Ember");
    await user.click(saveAs());
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Replace" }));
    expect(await screen.findByText("That saved theme no longer exists. Try saving again.")).toBeVisible();
    await waitFor(() => expect(sent.filter(({ route }) => route === LIST)).toHaveLength(2));
  });

  it("says the old page's sentence when a save or a replace fails without a reason", async () => {
    const { answers } = libraryServer(startingPresets(), { [POST]: status(500) });
    const { user, routes } = await library(answers);
    await user.type(nameField(), "Dusk");
    await user.click(saveAs());
    expect(await screen.findByText("Could not save the theme. Try again.")).toBeVisible();

    routes[POST] = exists("p-2", "Ember");
    routes["PUT /admin/theme/presets/p-2"] = status(500);
    await user.clear(nameField());
    await user.type(nameField(), "Ember");
    await user.click(saveAs());
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Replace" }));
    expect(await screen.findByText("Could not replace the theme. Try again.")).toBeVisible();
  });

  it("waits for its answer: busy, not disabled, and a second press sends nothing", async () => {
    const slow = later<unknown>();
    const { answers } = libraryServer();
    const created = answers[POST] as (sent: Sent) => unknown;
    const { sent, user } = await library({
      ...answers,
      [POST]: async (request: Sent) => (await slow.answer, created(request)),
    });
    await user.type(nameField(), "Slow");
    await user.click(saveAs());
    expect(saveAs()).toHaveAttribute("aria-busy", "true");
    expect(saveAs()).toBeEnabled();
    await user.click(saveAs());
    expect(to(sent, "POST")).toHaveLength(1);
    slow.give(null);
    await screen.findByText('Saved "Slow".');
    expect(saveAs()).not.toHaveAttribute("aria-busy");
  });

  it("hands a refused save back to the gate", async () => {
    const { user } = await library(libraryServer(startingPresets(), { [POST]: status(403) }).answers);
    await user.type(nameField(), "Nope");
    await user.click(saveAs());
    expect(await heading("No access")).toBeVisible();
    await settle();
    expect(screen.queryByText("Could not save the theme. Try again.")).toBeNull();
  });
});

describe("Load", () => {
  it("fills the editor's mode and colours, repaints the preview, says so, and sends nothing", async () => {
    const { sent, user } = await library();
    fireEvent.change(hex("secondary"), { target: { value: "bad" } });
    await waitFor(() => expect(rows()).toHaveLength(3));
    const before = sent.length;
    await user.click(loadOf("Ember"));

    expect(screen.getByLabelText("Mode")).toHaveValue("dark");
    expect(hex("primary")).toHaveValue("#C02645");
    expect(hex("secondary")).toHaveValue("#36C987");
    expect(hex("accent")).toHaveValue("#9442D7");
    expect(document.getElementById("admin-theme-primary-picker")).toHaveValue("#c02645");
    expect(hex("secondary")).not.toHaveAttribute("aria-invalid");
    const preview = screen.getByRole("region", { name: "Preview" });
    expect(preview.style.getPropertyValue("--preview-primary")).toBe("#c02645");
    expect(await screen.findByText('Loaded "Ember" — Save to publish it.')).toBeInTheDocument();
    expect(sent).toHaveLength(before);
  });

  it("loads System as the empty mode", async () => {
    const { user } = await library();
    await user.click(await screen.findByRole("button", { name: 'Load "Moss" into the editor' }));
    expect(screen.getByLabelText("Mode")).toHaveValue("");
  });
});

describe("Delete", () => {
  async function confirmDelete(user: Awaited<ReturnType<typeof library>>["user"], name: string) {
    await user.click(deleteOf(name));
    const question = await screen.findByRole("alertdialog", { name: `Delete "${name}"?` });
    expect(question).toHaveTextContent("The saved theme is removed. The published site theme does not change.");
    await user.click(within(question).getByRole("button", { name: "Delete" }));
    await screen.findByText(`Deleted "${name}".`);
  }

  it("deletes after the question, and the focus goes to the next theme's Load", async () => {
    const { sent, user } = await library();
    await waitFor(() => expect(rows()).toHaveLength(3));
    await confirmDelete(user, "Ember");
    expect(to(sent, "DELETE").map(({ route }) => route)).toEqual(["DELETE /admin/theme/presets/p-2"]);
    expect(names()).toEqual(["Ocean", "Moss"]);
    expect(panelTitle()).toHaveTextContent("2 of 24");
    await waitFor(() => expect(loadOf("Moss")).toHaveFocus());
  });

  it("goes to the previous Load after the last, and to the name field when none is left", async () => {
    const { user } = await library(libraryServer(startingPresets().slice(0, 2)).answers);
    await waitFor(() => expect(rows()).toHaveLength(2));
    await confirmDelete(user, "Ember");
    await waitFor(() => expect(loadOf("Ocean")).toHaveFocus());
    await confirmDelete(user, "Ocean");
    expect(await screen.findByText("No saved themes yet.")).toBeVisible();
    await waitFor(() => expect(nameField()).toHaveFocus());
  });

  it("sends nothing on Cancel and gives the focus back to Delete", async () => {
    const { sent, user } = await library();
    await waitFor(() => expect(rows()).toHaveLength(3));
    await user.click(deleteOf("Ember"));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Cancel" }));
    await settle();
    expect(to(sent, "DELETE")).toEqual([]);
    expect(deleteOf("Ember")).toHaveFocus();
    expect(rows()).toHaveLength(3);
  });

  it("says a failed delete in the old page's sentence, and keeps the row", async () => {
    const { user } = await library(
      libraryServer(startingPresets(), { "DELETE /admin/theme/presets/p-2": status(500) }).answers,
    );
    await waitFor(() => expect(rows()).toHaveLength(3));
    await user.click(deleteOf("Ember"));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete" }));
    expect(await screen.findByText("Could not delete the theme. Try again.")).toBeVisible();
    expect(rows()).toHaveLength(3);
    await waitFor(() => expect(deleteOf("Ember")).toHaveFocus());
  });

  it("hands a refused delete back to the gate", async () => {
    const { user } = await library(
      libraryServer(startingPresets(), { "DELETE /admin/theme/presets/p-2": status(403) }).answers,
    );
    await waitFor(() => expect(rows()).toHaveLength(3));
    await user.click(deleteOf("Ember"));
    await user.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Delete" }));
    expect(await heading("No access")).toBeVisible();
    await settle();
    expect(screen.queryByText("Ember")).toBeNull();
  });
});
