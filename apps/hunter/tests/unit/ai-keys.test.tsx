import { within } from "@testing-library/react";
import type { UserEvent } from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { MESSAGES } from "@/api/messages";
import { AI_KEY_ERRORS } from "@/domain/labels";
import { aiKey, aiKeys, profile } from "../stand-in";
import { screen, settle, status, waitFor } from "./page";
import {
  ASKS,
  asksBeforeClosing,
  bodyOf,
  GRANT,
  inTurn,
  KEYS,
  openProfile,
  part,
  SAVE,
  STEP_UP,
  stepUp,
} from "./profile-page";

/* R36: Profile's AI model part, ported from `frontend/js/hunter/hunter-ai-keys.js` and
   `frontend/tests/hunter-ai-keys.test.js`. */

// Plainly not a real key.
const SECRET = "ABSKexample-bedrock-api-key-0123456789";
const ADD = "POST /hunter/ai-keys";
const CHOOSE = "PUT /hunter/ai-keys/active";
const KEY = aiKey();
const TEST = `POST /hunter/ai-keys/${KEY.id}/test`;
const DELETE = `DELETE /hunter/ai-keys/${KEY.id}`;

const model = () => part("AI model");
const radios = () => within(screen.getByRole("radiogroup", { name: "AI model" })).getAllByRole("radio");
const checked = () => (radios().find((radio) => (radio as HTMLInputElement).checked) as HTMLInputElement)?.value;
const rowOf = (id: string) => document.querySelector(`[data-key-id="${id}"]`) as HTMLElement;
const addForm = () => document.getElementById("ai-key-add") as HTMLFormElement | null;
const inForm = () => within(addForm() as HTMLElement);
const keyBox = () => inForm().getByLabelText("Bedrock API key") as HTMLInputElement;
const formSays = () => (addForm() as HTMLElement).querySelector('[role="status"]')?.textContent;
const listSays = () =>
  [...(model().getByRole("radiogroup").parentElement as HTMLElement).querySelectorAll(':scope > [role="status"]')]
    .map(({ textContent }) => textContent)
    .join(" ");

const openKeys = async (list = aiKeys(), answers = {}) => {
  const page = await openProfile({ [KEYS]: list, ...answers });
  await model().findByRole("radiogroup");
  return page;
};

async function fill(
  user: UserEvent,
  { label = "Work", region = "us-west-2", id = "us.amazon.nova-pro-v1:0", key = SECRET, activate = false } = {},
) {
  if (label) await user.type(inForm().getByLabelText("Name"), label);
  await user.selectOptions(inForm().getByLabelText("Region"), region);
  if (id) await user.type(inForm().getByLabelText("Model ID"), id);
  if (key) await user.type(keyBox(), key);
  if (activate) await user.click(inForm().getByRole("checkbox", { name: "Make it active" }));
}

/** Nothing on the page, in the address or in storage holds the key. */
function keyIsGone() {
  expect(keyBox()).toHaveValue("");
  expect(document.body.innerHTML).not.toContain(SECRET);
  expect(window.location.href).not.toContain(SECRET);
  expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain(SECRET);
}

describe("the keys", () => {
  it("are a radio group named AI model: the System key first, then each saved key with what is known of it", async () => {
    await openKeys(
      aiKeys({
        keys: [KEY, aiKey({ id: "k2", label: "Lab", reads_documents: false, last_error: "ai_key_refused", calls: 1 })],
      }),
    );
    expect(radios().map((radio) => (radio as HTMLInputElement).value)).toEqual(["system", KEY.id, "k2"]);
    expect(checked()).toBe("system");
    const system = screen.getByRole("radio", { name: /^System key/ });
    expect(system).toHaveAccessibleName(/claude-haiku-4-5/);
    expect(system).toHaveAccessibleName(/Recorded in your daily AI usage/);

    const first = within(rowOf(KEY.id));
    expect(first.getByRole("radio")).toHaveAccessibleName(/^Personal/);
    expect(first.getByText("us.anthropic.claude-sonnet-4-5-20250929-v1:0 · us-east-1 · …WXYZ")).toBeVisible();
    expect(first.getByText("Reads resumes")).toBeVisible();
    expect(first.getByText("3 calls · 1,200 in / 340 out tokens")).toBeVisible();

    const second = within(rowOf("k2"));
    expect(second.getByText("Can't read resume files")).toBeVisible();
    expect(second.getByText(/^1 call · /)).toBeVisible();
    expect(second.getByText(AI_KEY_ERRORS.ai_key_refused)).toBeVisible();
    expect(second.queryByText(/ai_key_refused/)).toBeNull();
    expect(second.getByRole("button", { name: "Test Lab" })).toBeVisible();
    expect(second.getByRole("button", { name: "Delete Lab" })).toBeVisible();
  });

  it("check the active one, and the add form offers the regions and a typed model", async () => {
    await openKeys(aiKeys({ active_key_id: KEY.id, keys: [aiKey({ active: true })] }));
    expect(checked()).toBe(KEY.id);

    const region = inForm().getByLabelText("Region") as HTMLSelectElement;
    expect([...region.options].map(({ value }) => value)).toEqual(["us-east-1", "us-west-2", "eu-west-1"]);
    expect(region).toHaveValue("us-east-1");
    const modelId = inForm().getByLabelText("Model ID");
    expect(modelId).toHaveAttribute("type", "text");
    expect(modelId).not.toHaveAttribute("list");
    expect(keyBox()).toHaveAttribute("type", "password");
    expect(keyBox()).toHaveAttribute("autocomplete", "off");
    expect(keyBox()).toHaveAttribute("spellcheck", "false");
    expect(inForm().getByRole("checkbox", { name: "Make it active" })).not.toBeChecked();
    expect(inForm().getByText(/technically decrypt/)).toBeInTheDocument();
    // Closed while there are keys already.
    expect(addForm()?.closest("details")).not.toHaveAttribute("open");
  });

  it("hide the add form at the most keys allowed", async () => {
    await openKeys(aiKeys({ max_keys: 1, keys: [KEY] }));
    expect(addForm()).toBeNull();
    expect(model().getByText("You have saved 1 keys, the most allowed. Delete one to add another.")).toBeVisible();
  });

  it("write what the server sends as text", async () => {
    await openKeys(aiKeys({ keys: [aiKey({ label: "<img src=x onerror=alert(1)>" })] }));
    expect(model().getByText("<img src=x onerror=alert(1)>")).toBeVisible();
    expect(document.querySelector("img")).toBeNull();
  });

  it("keep the System key without a sealing key on the server, and say so instead of the form", async () => {
    await openKeys(aiKeys({ configured: false }));
    expect(radios().map((radio) => (radio as HTMLInputElement).value)).toEqual(["system"]);
    expect(addForm()).toBeNull();
    expect(document.querySelector('[name="api_key"]')).toBeNull();
    expect(model().getByText("Personal keys are not set up on this server yet.")).toBeVisible();
  });

  it("say when they could not be read, without an alert, and ask again on Retry", async () => {
    const { user, routes, to } = await openProfile({ [KEYS]: status(500) });
    expect(await model().findByText("Could not load your AI keys. The System key keeps working.")).toBeVisible();
    expect(model().queryByRole("alert")).toBeNull();
    routes[KEYS] = aiKeys();
    await user.click(model().getByRole("button", { name: "Retry" }));
    expect(await model().findByRole("radiogroup")).toBeVisible();
    expect(to(KEYS)).toHaveLength(2);
  });
});

describe("choosing", () => {
  it("sends the chosen key, then the System key as null", async () => {
    const { user, to } = await openKeys(aiKeys({ keys: [KEY] }), {
      [CHOOSE]: ({ json }: { json: { key_id: string | null } }) =>
        aiKeys({ active_key_id: json.key_id, keys: [aiKey({ active: json.key_id !== null })] }),
    });
    await user.click(screen.getByRole("radio", { name: /^Personal/ }));
    expect(await screen.findByText("Hunter now uses your key Personal.")).toBeVisible();
    expect(bodyOf(to(CHOOSE))).toEqual({ key_id: KEY.id });
    expect(checked()).toBe(KEY.id);

    await user.click(screen.getByRole("radio", { name: /^System key/ }));
    expect(await screen.findByText("Hunter now uses the System key.")).toBeVisible();
    expect(bodyOf(to(CHOOSE), 1)).toEqual({ key_id: null });
    expect(checked()).toBe("system");
  });

  it("puts the previous choice back on a refusal, and says why politely", async () => {
    const { user } = await openKeys(aiKeys({ keys: [KEY] }), { [CHOOSE]: status(404, "not_found") });
    await user.click(screen.getByRole("radio", { name: /^Personal/ }));
    await waitFor(() => expect(listSays()).toBe(MESSAGES.not_found));
    expect(checked()).toBe("system");
    expect(model().queryByRole("alert")).toBeNull();
  });
});

describe("adding", () => {
  it("asks for the step-up, sends once more, and the key field is empty from the first send", async () => {
    const added = aiKey({ id: "k9", label: "Work", active: true, region: "us-west-2" });
    const { user, to } = await openKeys(aiKeys(), { [ADD]: inTurn(ASKS, added), [STEP_UP]: GRANT });
    expect(addForm()?.closest("details")).toHaveAttribute("open");
    await fill(user, { activate: true });
    await user.click(inForm().getByRole("button", { name: "Save key" }));

    await screen.findByRole("dialog", { name: "Confirm it is you" });
    expect(keyBox()).toHaveValue("");
    await user.type(stepUp().getByLabelText("Password"), "pw");
    await user.click(stepUp().getByRole("button", { name: "Confirm" }));

    await waitFor(() => expect(formSays()).toBe("Saved Work. It can read resume files. Hunter now uses it."));
    const posts = to(ADD);
    expect(posts).toHaveLength(2);
    expect(bodyOf(posts, 1)).toEqual({
      label: "Work",
      region: "us-west-2",
      model_id: "us.amazon.nova-pro-v1:0",
      api_key: SECRET,
      activate: true,
    });
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(inForm().getByLabelText("Name")).toHaveValue("");
    expect(checked()).toBe("k9");
    expect(rowOf("k9")).not.toBeNull();
    keyIsGone();
  });

  it("saves nothing when the step-up is cancelled, and the key field is still empty", async () => {
    const { user, to } = await openKeys(aiKeys(), { [ADD]: ASKS });
    await fill(user);
    await user.click(inForm().getByRole("button", { name: "Save key" }));
    await user.click(await stepUp().findByRole("button", { name: "Cancel" }));

    await waitFor(() => expect(formSays()).toBe("Nothing was saved: the confirmation was cancelled."));
    expect(to(ADD)).toHaveLength(1);
    expect(screen.queryByRole("dialog")).toBeNull();
    keyIsGone();
  });

  it("says a refused probe in words, keeps the rest to fix and send again, and empties the key field", async () => {
    const { user } = await openKeys(aiKeys(), { [ADD]: status(422, "ai_key_refused") });
    await fill(user);
    await user.click(inForm().getByRole("button", { name: "Save key" }));

    await waitFor(() => expect(formSays()).toBe(MESSAGES.ai_key_refused));
    expect(inForm().queryByRole("alert")).toBeNull();
    expect(inForm().getByLabelText("Name")).toHaveValue("Work");
    expect(radios()).toHaveLength(1);
    keyIsGone();
  });

  it("marks the field a 422 names, and the key field is empty all the same", async () => {
    const { user } = await openKeys(aiKeys(), {
      [ADD]: status(422, [{ loc: ["body", "model_id"], msg: "String should match pattern" }]),
    });
    await fill(user, { id: "bad id" });
    await user.click(inForm().getByRole("button", { name: "Save key" }));

    await waitFor(() => expect(inForm().getByLabelText("Model ID")).toHaveAttribute("aria-invalid", "true"));
    expect(formSays()).toBe("Check Model ID: String should match pattern.");
    expect(inForm().getByLabelText("Model ID")).toHaveFocus();
    keyIsGone();
  });

  it("checks for empty fields before sending, and empties the key field then too", async () => {
    const { user, to } = await openKeys();
    await fill(user, { label: "" });
    await user.type(inForm().getByLabelText("Name"), "   ");
    await user.click(inForm().getByRole("button", { name: "Save key" }));

    expect(to(ADD)).toHaveLength(0);
    expect(inForm().getByLabelText("Name")).toHaveAttribute("aria-invalid", "true");
    expect(inForm().getByLabelText("Name")).toHaveFocus();
    expect(formSays()).toBe("Enter a name for this key.");
    keyIsGone();
  });

  it("says in the list that it was saved when the form goes at the most keys allowed", async () => {
    const { user } = await openKeys(aiKeys({ max_keys: 1 }), { [ADD]: aiKey({ id: "k9", label: "Work" }) });
    await fill(user);
    await user.click(inForm().getByRole("button", { name: "Save key" }));
    await waitFor(() => expect(listSays()).toBe("Saved Work. It can read resume files."));
    expect(addForm()).toBeNull();
  });
});

describe("Test and Delete", () => {
  it("Test probes the key again and shows what it found, with the focus where it was", async () => {
    const { user, to } = await openKeys(aiKeys({ keys: [KEY] }), {
      [TEST]: aiKey({ reads_documents: false, last_error: "ai_key_throttled" }),
    });
    const button = screen.getByRole("button", { name: "Test Personal" });
    await user.click(button);

    await waitFor(() => expect(listSays()).toMatch(/^Personal failed its test: AWS is limiting your AI key/));
    expect(to(TEST)).toHaveLength(1);
    const row = within(rowOf(KEY.id));
    expect(row.getByText("Can't read resume files")).toBeVisible();
    expect(row.getByText(AI_KEY_ERRORS.ai_key_throttled)).toBeVisible();
    expect(screen.getByRole("button", { name: "Test Personal" })).toHaveFocus();
  });

  it("Test on a working key says so", async () => {
    const { user } = await openKeys(aiKeys({ keys: [aiKey({ last_error: "ai_key_refused" })] }), {
      [TEST]: aiKey({ last_checked_at: "2026-12-23T08:00:00Z" }),
    });
    await user.click(screen.getByRole("button", { name: "Test Personal" }));
    await waitFor(() => expect(listSays()).toBe("Personal works, and it can read resume files."));
    expect(within(rowOf(KEY.id)).queryByText(/AWS refused/)).toBeNull();
  });

  it("Delete asks first: Cancel sends nothing, and yes goes back to the System key", async () => {
    const { user, to } = await openKeys(aiKeys({ active_key_id: KEY.id, keys: [aiKey({ active: true })] }), {
      [DELETE]: new Response(null, { status: 204 }),
    });
    await user.click(screen.getByRole("button", { name: "Delete Personal" }));
    const question = within(screen.getByRole("alertdialog", { name: "Delete this AI key?" }));
    expect(question.getByText(/^Delete "Personal"\? Hunter forgets it for good\./)).toBeVisible();
    await user.click(question.getByRole("button", { name: "Cancel" }));
    expect(to(DELETE)).toHaveLength(0);
    expect(rowOf(KEY.id)).not.toBeNull();

    await user.click(screen.getByRole("button", { name: "Delete Personal" }));
    await user.click(
      within(screen.getByRole("alertdialog", { name: "Delete this AI key?" })).getByRole("button", {
        name: "Delete key",
      }),
    );
    expect(await screen.findByText("Deleted Personal.")).toBeVisible();
    expect(to(DELETE)).toHaveLength(1);
    expect(rowOf(KEY.id)).toBeNull();
    expect(checked()).toBe("system");
    await waitFor(() => expect(screen.getByRole("radio", { name: /^System key/ })).toHaveFocus());
  });

  it("a delete below the most keys allowed brings the add form back", async () => {
    const { user } = await openKeys(aiKeys({ max_keys: 1, keys: [KEY] }), {
      [DELETE]: new Response(null, { status: 204 }),
    });
    expect(addForm()).toBeNull();
    await user.click(screen.getByRole("button", { name: "Delete Personal" }));
    await user.click(screen.getByRole("button", { name: "Delete key" }));
    await waitFor(() => expect(addForm()).not.toBeNull());
  });
});

describe("beside the profile form", () => {
  it("is outside the form, its edits and what it sends", async () => {
    const { user, to } = await openKeys(aiKeys({ keys: [KEY] }), { [SAVE]: profile() });
    const form = screen.getByRole("form", { name: "Profile" });
    expect(form).not.toContainElement(model().getByRole("radiogroup"));
    expect(form.compareDocumentPosition(screen.getByRole("region", { name: "AI model" }))).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );

    await user.click(screen.getByText("Add your own Bedrock API key"));
    await user.type(inForm().getByLabelText("Name"), "Typing");
    await user.type(keyBox(), SECRET);
    expect(screen.queryByText(/You have unsaved changes/)).toBeNull();
    expect(asksBeforeClosing()).toBe(false);

    await user.click(screen.getByRole("button", { name: "Save profile" }));
    await screen.findByText("Profile saved.");
    const sent = bodyOf(to(SAVE));
    // `region` is the profile's own State or province.
    for (const name of ["label", "model_id", "api_key", "activate", "key_id"]) expect(sent).not.toHaveProperty(name);
    expect(JSON.stringify(sent)).not.toContain(SECRET);
    await settle();
  });
});
