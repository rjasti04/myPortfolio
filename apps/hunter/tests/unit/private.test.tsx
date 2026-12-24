import { QueryClient } from "@tanstack/react-query";
import { expect, it, vi } from "vitest";
import { fireEvent, within } from "@testing-library/react";
import {
  aiKey,
  aiKeys,
  applications,
  automationStatus,
  detail,
  DOCUMENTS,
  followUp,
  ACCOUNTS,
  linkedInText,
  MAIL,
  manyJobs,
  portalAccounts,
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
import { REMASK_MS } from "@/domain/vault";
import { act, fromAnotherTab, heading, open, screen, settle, status, waitFor } from "./page";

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

/**
 * Email and Vault (step E): the IMAP app password, a portal password typed, generated or
 * revealed, and the export are kept nowhere but on the screen, for as long as they are there.
 * A revealed password leaves the page after 30 seconds, and everything leaves it with the
 * session.
 */
it("keeps the app password, portal passwords and the export out of storage, the address and the cache", async () => {
  // Plainly not real passwords.
  const APP_PASSWORD = "example-app-password-0123";
  const TYPED = "Typed-Portal-1-example";
  const GENERATED = "G3n&Pass!-example";
  const REVEALED = "Tr0ub4dor&3-example";
  const STEP_UP = "correct horse battery staple";
  const CSV = "vendor,login_email,password\nworkday,sam@example.com,Exported-Pass-9-example";
  const [ACME] = ACCOUNTS as [(typeof ACCOUNTS)[0]];
  const written: string[] = [];
  const setItem = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    written.push(key);
    setItem.call(this, key, value);
  });
  const clients: QueryClient[] = [];
  const mount = QueryClient.prototype.mount;
  vi.spyOn(QueryClient.prototype, "mount").mockImplementation(function (this: QueryClient) {
    clients.push(this);
    mount.call(this);
  });
  const files: Blob[] = [];
  vi.spyOn(URL, "createObjectURL").mockImplementation((file) => {
    files.push(file as Blob);
    return "blob:file";
  });
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  /** The first answer asks for the step-up, the next ones are `then`. */
  const stepUpFirst = (then: () => unknown) => {
    let calls = 0;
    return () => (calls++ ? then() : status(403, "step_up_required"));
  };
  let mailbox: unknown = MAIL.none;
  const { user } = await open("/email", {
    "GET /hunter/mail": () => mailbox,
    "GET /hunter/mail/messages": { items: [] },
    "POST /hunter/mail/imap": () => (mailbox = MAIL.active),
    "GET /hunter/vault/accounts": portalAccounts(),
    "GET /hunter/automation/status": automationStatus(),
    "POST /hunter/step-up": { step_up_expires_at: "2026-12-23T09:05:00Z", max_age_seconds: 300 },
    "POST /hunter/vault/accounts": stepUpFirst(() => ({ account: ACME, generated_password: null })),
    [`POST /hunter/vault/accounts/${ACME.id}/rotate`]: { account: ACME, generated_password: GENERATED },
    "POST /hunter/vault/export": stepUpFirst(() => new Response(CSV, { headers: { "Content-Type": "text/csv" } })),
    [`POST /hunter/vault/accounts/${ACME.id}/reveal`]: stepUpFirst(() => ({
      login_url: ACME.login_url,
      login_email: ACME.login_email,
      username: null,
      password: REVEALED,
    })),
  });
  const stepUp = async () => {
    const dialog = within(await screen.findByRole("dialog", { name: "Confirm it is you" }));
    await user.type(dialog.getByLabelText("Password"), STEP_UP);
    return dialog.getByRole("button", { name: "Confirm" });
  };
  const said = () => screen.getByRole("status", { name: "Latest change" });

  // The mailbox, by IMAP.
  const imap = within(await screen.findByRole("form", { name: "IMAP mailbox" }));
  written.length = 0;
  await user.type(imap.getByLabelText("Username"), "sam@example.com");
  await user.type(imap.getByLabelText("App password"), APP_PASSWORD);
  await user.click(imap.getByRole("button", { name: "Connect IMAP" }));
  await waitFor(() => expect(said()).toHaveTextContent("Mailbox connected."));

  // A portal account with a typed password, through the step-up.
  await user.click(screen.getAllByRole("link", { name: "Vault" })[0] as HTMLElement);
  await heading("Vault");
  await user.click(await screen.findByText("Add a portal account", { selector: "summary" }));
  const add = within(document.getElementById("hunter-vault-add") as HTMLElement);
  await user.type(add.getByLabelText("Sign-in address"), "https://acme.wd5.myworkdayjobs.com/login");
  await user.type(add.getByLabelText("Sign-in email"), "sam@example.com");
  await user.type(add.getByLabelText("Password"), TYPED);
  await user.click(add.getByRole("button", { name: "Save account" }));
  await user.click(await stepUp());
  await waitFor(() => expect(said()).toHaveTextContent("Portal account saved."));

  // Rotated to a generated one, which is shown once and left on the page.
  await user.click(screen.getByRole("button", { name: "Rotate the password for Acme Analytics" }));
  const rotate = within(screen.getByRole("form", { name: "Rotate the password for Acme Analytics" }));
  await user.click(rotate.getByRole("button", { name: "Rotate" }));
  const once = within(await screen.findByRole("group", { name: "New password" }));
  expect(once.getByLabelText("Generated password")).toHaveValue(GENERATED);

  // The export, asked first and through the step-up.
  await user.click(screen.getByRole("button", { name: "Export CSV" }));
  const asked = within(await screen.findByRole("alertdialog", { name: "Export your portal passwords?" }));
  await user.click(asked.getByRole("button", { name: "Export passwords" }));
  await user.click(await stepUp());
  await waitFor(() => expect(files).toHaveLength(1));
  // jsdom's Blob has no text(): read it as the browser would.
  const exported = await new Promise<string>((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.readAsText(files[0] as Blob);
  });
  expect(exported).toBe(CSV);

  // A reveal, through the step-up, with the clock stopped to see it go.
  await user.click(screen.getByRole("button", { name: "Reveal the password for Acme Analytics" }));
  const confirm = await stepUp();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    fireEvent.click(confirm);
    for (let round = 0; round < 10; round++) await act(() => vi.advanceTimersByTimeAsync(0));
    expect(document.body.textContent).toContain(REVEALED);

    const secrets = [APP_PASSWORD, TYPED, GENERATED, REVEALED, STEP_UP, CSV, "Exported-Pass-9-example"];
    const allowed = new Set(["rj_access_token", "rj_refresh_token", "theme", "hunter.notes.dismissed"]);
    expect(written.filter((key) => !allowed.has(key))).toEqual([]);
    expect(Object.keys({ ...localStorage, ...sessionStorage }).filter((key) => !allowed.has(key))).toEqual([]);
    const stored = JSON.stringify({ ...localStorage, ...sessionStorage });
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
    // The cache does hold the account the export and the reveal were about: it is the one looked into.
    expect(held).toContain(ACME.login_email);
    for (const secret of secrets) {
      expect(stored).not.toContain(secret);
      expect(window.location.href).not.toContain(secret);
      expect(window.location.href).not.toContain(encodeURIComponent(secret));
      expect(JSON.stringify(window.history.state)).not.toContain(secret);
      expect(held).not.toContain(secret);
    }
    // None of them is in a field, but the one shown once.
    for (const box of document.querySelectorAll("input")) {
      if (box.value !== GENERATED) expect(secrets).not.toContain(box.value);
    }

    // 30 seconds on, the revealed password has left the page.
    await act(async () => void vi.advanceTimersByTime(REMASK_MS));
    expect(document.body.textContent).not.toContain(REVEALED);
  } finally {
    vi.useRealTimers();
  }

  // The session ends: the generated password goes with the page.
  localStorage.removeItem("rj_access_token");
  fromAnotherTab("rj_access_token");
  await heading("Log in to use Hunter");
  expect(document.body.textContent).not.toContain(GENERATED);
  for (const box of document.querySelectorAll("input")) expect([GENERATED, REVEALED]).not.toContain(box.value);
});
