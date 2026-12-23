import { QueryClient } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { within } from "@testing-library/react";
import {
  aiKey,
  aiKeys,
  applications,
  automationStatus,
  detail,
  DOCUMENTS,
  followUp,
  linkedInText,
  manyJobs,
  profile,
  question,
  SEARCHES,
  setup,
  storedAnswer,
  savedAnswer,
  sponsors,
  suggestion,
  translation,
  user as account,
} from "../stand-in";
import { act, heading, open, screen, settle, status, waitFor } from "./page";

/**
 * Jobs, mail and searches are nobody else's business. They stay in memory: what is
 * written to storage would outlive the session.
 */
it("writes nothing to the browser but the theme and the session", async () => {
  const written: string[] = [];
  const setItem = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    written.push(key);
    setItem.call(this, key, value);
  });
  const { user } = await open("/", {
    "GET /hunter/applications": applications(manyJobs()),
    "GET /hunter/suggestions": { items: [suggestion()] },
    "GET /hunter/follow-ups": { items: [followUp()] },
    "GET /hunter/setup": setup(),
    "GET /hunter/documents": DOCUMENTS,
    "GET /hunter/applications/job-4": detail("needs_input", {}, { block_reason: "jd_text_required" }),
    "GET /hunter/sponsors/lookup?application_id=job-4": sponsors(),
    "GET /hunter/answers": { items: [savedAnswer()] },
  });
  written.length = 0;
  await heading("9 things need you");
  await user.click(screen.getByRole("button", { name: /Draft a follow-up/ }));
  await user.click(screen.getByRole("button", { name: "Close" }));
  await user.click(screen.getAllByRole("link", { name: "Jobs" })[0] as HTMLElement);
  await user.type(await screen.findByRole("searchbox", { name: "Search" }), "Fabrikam");
  await user.selectOptions(screen.getByRole("combobox", { name: "Status" }), "group:progress");
  await user.click(screen.getByRole("button", { name: "Board" }));
  await user.click(screen.getAllByRole("button", { name: "Use dark colours" })[0] as HTMLElement);
  await user.clear(screen.getByRole("searchbox", { name: "Search" }));
  await user.selectOptions(screen.getByRole("combobox", { name: "Status" }), "");
  await user.click(screen.getByRole("link", { name: "Staff Data Engineer" }));
  await user.type(await screen.findByRole("textbox", { name: "Job description" }), "We build Fabrikam");
  await user.click(screen.getByRole("button", { name: "Show answer: Gender" }));
  await screen.findByText("Rather not say");
  await act(async () => {});

  expect(written).toEqual(["theme"]);
  expect(document.documentElement.dataset.theme).toBe("dark");
  // Nor to the address, which ends up in the history.
  expect(window.location.search + window.location.hash).toBe("");
  expect(JSON.stringify(window.history.state)).not.toMatch(/Fabrikam|group/);
});

/**
 * What is pasted to be translated, and what the model wrote from a resume, stay in memory
 * for the session. The one thing a page keeps in storage is which notes were hidden.
 */
it("keeps translations and LinkedIn text in memory, and writes only the names of hidden notes", async () => {
  const written: [string, string][] = [];
  const setItem = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    written.push([key, value]);
    setItem.call(this, key, value);
  });
  const { user } = await open("/resumes", {
    "GET /hunter/documents": DOCUMENTS,
    "GET /hunter/experiments": { items: [] },
    "GET /hunter/searches": SEARCHES,
    "POST /hunter/translations": translation({ output: { text: "Fabrikam en español" } }),
    "POST /hunter/linkedin-text": linkedInText(),
  });
  const part = within(await screen.findByRole("region", { name: "Translate & LinkedIn" }));
  written.length = 0;
  await user.click(part.getByRole("radio", { name: "Text I paste" }));
  await user.type(part.getByRole("textbox", { name: "Text to translate" }), "Fabrikam secret");
  await user.click(part.getByRole("button", { name: "Translate" }));
  await screen.findByRole("textbox", { name: "Translated text (Spanish)" });
  await user.click(part.getByRole("button", { name: "Write LinkedIn text" }));
  await user.type(await screen.findByRole("textbox", { name: "Headline" }), " edited");
  await user.click(screen.getByRole("button", { name: "Hide this note" }));
  await act(async () => {});

  expect(written).toEqual([["hunter.notes.dismissed", '["resumes"]']]);
  const stored = JSON.stringify({ ...localStorage, ...sessionStorage });
  expect(stored).not.toMatch(/Fabrikam|Ingénieur|propos|edited/);
  expect(window.location.search).toBe("");
  expect(JSON.stringify(window.history.state)).not.toMatch(/Fabrikam|Ingénieur/);
});

/**
 * Profile and Answers (step D): the password and the code of a step-up, a Bedrock key and a
 * special-category answer are kept nowhere but on the screen, for as long as they are there.
 * An unsaved profile stays in memory, never in storage.
 */
it("keeps the step-up, an AI key and a special answer out of storage, the address and the cache", async () => {
  const PASSWORD = "correct horse battery staple";
  const CODE = "246810";
  // Plainly not a real key.
  const SECRET = "ABSKexample-bedrock-api-key-0123456789";
  const VETERAN = "I am not a protected veteran";
  const written: [string, string][] = [];
  const setItem = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    written.push([key, value]);
    setItem.call(this, key, value);
  });
  // The session's own client, to look into what it holds.
  const clients: QueryClient[] = [];
  const mount = QueryClient.prototype.mount;
  vi.spyOn(QueryClient.prototype, "mount").mockImplementation(function (this: QueryClient) {
    clients.push(this);
    mount.call(this);
  });
  let adds = 0;
  const { user } = await open("/profile", {
    "GET /auth/me": account({ is_totp_enabled: true }),
    "GET /hunter/profile": profile(),
    "GET /hunter/automation/status": automationStatus({ worker_enabled: false, worker_online: false }),
    "GET /hunter/ai-keys": aiKeys(),
    "POST /hunter/ai-keys": () => (adds++ ? aiKey({ label: "Work" }) : status(403, "step_up_required")),
    "POST /hunter/step-up": { step_up_expires_at: "2026-12-23T09:05:00Z", max_age_seconds: 300 },
    "GET /hunter/catalog?regions=US": {
      version: "2026-10",
      count: 1,
      regions: ["US"],
      questions: [
        question({
          key: "protected_veteran_status",
          category: "eeo_self_id",
          typical_phrasings: ["Veteran Status"],
          answer_type: "single_select",
          sensitivity: "special_category",
          default_mode: "decline",
          options: [VETERAN, "I don't wish to answer"],
          core: true,
        }),
      ],
    },
    "GET /hunter/answers": {
      items: [storedAnswer({ question_key: "protected_veteran_status", value: VETERAN, sensitivity: "special" })],
    },
  });
  await screen.findByRole("button", { name: "Save profile" });
  written.length = 0;

  // An edit that is not saved: a draft, in memory.
  await user.type(screen.getByRole("textbox", { name: "City" }), " Fabrikam");
  const form = await waitFor(() => document.getElementById("ai-key-add") as HTMLFormElement);
  const inForm = within(form);
  await user.type(inForm.getByLabelText("Name"), "Work");
  await user.type(inForm.getByLabelText("Model ID"), "us.amazon.nova-pro-v1:0");
  await user.type(inForm.getByLabelText("Bedrock API key"), SECRET);
  await user.click(inForm.getByRole("button", { name: "Save key" }));
  const stepUp = within(await screen.findByRole("dialog", { name: "Confirm it is you" }));
  // While the dialog waits, the key that is to be sent is not in what the session holds either.
  const waiting = clients[0]
    ?.getMutationCache()
    .getAll()
    .map(({ state }) => state.variables);
  expect(waiting).toHaveLength(1);
  expect(JSON.stringify(waiting)).not.toContain(SECRET);
  await user.type(stepUp.getByLabelText("Password"), PASSWORD);
  await user.type(stepUp.getByLabelText("6-digit code"), CODE);
  await user.click(stepUp.getByRole("button", { name: "Confirm" }));
  await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  await waitFor(() => expect(adds).toBe(2));

  await user.click(screen.getAllByRole("link", { name: "Answers" })[0] as HTMLElement);
  await heading("Answers");
  await user.click(await screen.findByRole("button", { name: "Show answer: Veteran Status" }));
  expect(screen.getByRole("radio", { name: VETERAN })).toBeChecked();
  await settle();

  expect(written).toEqual([]);
  const stored = JSON.stringify({ ...localStorage, ...sessionStorage });
  expect(Object.keys({ ...localStorage, ...sessionStorage }).sort()).toEqual(["rj_access_token", "rj_refresh_token"]);
  for (const kept of [PASSWORD, CODE, SECRET, VETERAN, "Fabrikam"]) {
    expect(stored).not.toContain(kept);
    expect(window.location.href).not.toContain(encodeURIComponent(kept));
    expect(JSON.stringify(window.history.state)).not.toContain(kept);
  }
  // The draft and the answers are the session's own. The password, the code and the key are not even that.
  const [client] = clients;
  expect(client).toBeDefined();
  const held = JSON.stringify([
    client
      ?.getQueryCache()
      .getAll()
      .map(({ queryKey, state }) => [queryKey, state.data]),
    client
      ?.getMutationCache()
      .getAll()
      .map(({ state }) => [state.variables, state.data]),
  ]);
  expect(held).toContain("Fabrikam");
  for (const secret of [PASSWORD, CODE, SECRET]) expect(held).not.toContain(secret);
});
