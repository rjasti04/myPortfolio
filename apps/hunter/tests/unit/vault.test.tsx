import { fireEvent, within } from "@testing-library/react";
import { describe, expect, it, onTestFinished, vi } from "vitest";
import { MESSAGES } from "@/api/messages";
import { EXPORT_FILE, EXPORTED, PURPOSE, REMASK_MS, ROTATE_MISSING, SAID } from "@/domain/vault";
import { NOT_SAVED } from "@/domain/stepup";
import { ACCOUNTS, automationStatus, portalAccount, portalAccounts } from "../stand-in";
import { act, fromAnotherTab, heading, later, open, screen, settle, status, waitFor } from "./page";

/* R40: Vault's accounts, ported from `frontend/js/hunter/hunter-vault.js` and
   `frontend/tests/hunter-vault.test.js`: the notice first, the reveal for 30 seconds through
   the step-up, the password generated once, Rotate, Forget and the export. */

const LIST = "GET /hunter/vault/accounts";
const STATUS = "GET /hunter/automation/status";
const STEP_UP = "POST /hunter/step-up";
const ADD = "POST /hunter/vault/accounts";
const EXPORT = "POST /hunter/vault/export";
const GRANT = { step_up_expires_at: "2026-12-23T09:05:00Z", max_age_seconds: 300 };
const ASKS = status(403, "step_up_required");

const [ACME, GLOBEX, INITECH] = ACCOUNTS as [
  ReturnType<typeof portalAccount>,
  ReturnType<typeof portalAccount>,
  ReturnType<typeof portalAccount>,
];
const REVEAL = `POST /hunter/vault/accounts/${ACME.id}/reveal`;
const ROTATE = `POST /hunter/vault/accounts/${ACME.id}/rotate`;
const FORGET = `DELETE /hunter/vault/accounts/${ACME.id}`;

// Plainly not real passwords.
const SECRET = "Tr0ub4dor&3-example";
const TYPED = "Portal-Only-1-example";
const GENERATED = "G3n-Pass!-example";

const revealed = (password = SECRET) => ({
  login_url: ACME.login_url,
  login_email: ACME.login_email,
  username: null,
  password,
});

/** Each answer in turn, the last one for good. */
const inTurn = (...answers: unknown[]) => {
  let at = 0;
  return () => answers[Math.min(at++, answers.length - 1)];
};

async function openVault(answers: Parameters<typeof open>[1] = {}) {
  const page = await open("/vault", { [LIST]: portalAccounts(), [STATUS]: automationStatus(), ...answers });
  await heading("Vault");
  await screen.findByRole("note");
  return page;
}

const rowOf = (id: string) => document.querySelector<HTMLElement>(`li[data-id="${id}"]`) as HTMLElement;
const inRow = (id: string) => within(rowOf(id));
const addForm = () => document.getElementById("hunter-vault-add") as HTMLFormElement;
const inForm = () => within(addForm());
const stepUp = () => within(screen.getByRole("dialog", { name: "Confirm it is you" }));
const question = (name: string | RegExp) => within(screen.getByRole("alertdialog", { name }));
const follows = (a: Node, b: Node) => Boolean(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);

/** Every sentence the live region says, in order, once each time it changes. */
function listen(): string[] {
  const region = screen.getByRole("status", { name: "Latest change" });
  const heard: string[] = [];
  const observer = new MutationObserver(() => {
    const text = region.textContent ?? "";
    if (text && heard.at(-1) !== text) heard.push(text);
  });
  observer.observe(region, { subtree: true, childList: true, characterData: true });
  onTestFinished(() => observer.disconnect());
  return heard;
}

/** With the clock stopped: lets what is on its way arrive. */
async function flush() {
  for (let round = 0; round < 10; round++) await act(() => vi.advanceTimersByTimeAsync(0));
}
const stopTheClock = () => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
const tick = (ms: number) => act(async () => void vi.advanceTimersByTime(ms));

/** Nothing on the page, in the address or in storage holds it. */
function isGone(secret: string) {
  // As text: the markup would write "&" as "&amp;".
  expect(document.body.textContent).not.toContain(secret);
  for (const box of document.querySelectorAll("input")) expect(box.value).not.toBe(secret);
  expect(window.location.href).not.toContain(secret);
  expect(JSON.stringify({ ...localStorage, ...sessionStorage })).not.toContain(secret);
}

describe("the page", () => {
  it("shows the operator notice, the purpose line, the accounts and then the add form, in that order", async () => {
    await openVault();
    const notice = screen.getByRole("note");
    expect(notice).toHaveTextContent("Who can see these: The site operator can technically decrypt stored passwords.");
    expect(within(notice).queryByRole("button")).toBeNull();
    const purpose = screen.getByText(PURPOSE);
    const accounts = screen.getByRole("region", { name: /^Portal accounts/ });
    expect(follows(notice, purpose)).toBe(true);
    expect(follows(purpose, accounts)).toBe(true);
    expect(follows(accounts, addForm())).toBe(true);
    expect((addForm().closest("details") as HTMLDetailsElement).open).toBe(false);
  });

  it("lists the accounts still there, each in words, and never the removed one", async () => {
    await openVault();
    expect(screen.getByRole("heading", { level: 2, name: /^Portal accounts\s*3$/ })).toBeVisible();
    expect(document.querySelectorAll("li[data-id]")).toHaveLength(3);
    expect(rowOf(ACCOUNTS[3]!.id)).toBeNull();
    const acme = rowOf(ACME.id);
    expect(acme).toHaveTextContent("acme.wd5.myworkdayjobs.com");
    expect(acme).toHaveTextContent("sam@example.com");
    expect(acme).toHaveTextContent("Active");
    expect(acme).toHaveTextContent("No login recorded");
    expect(acme).toHaveTextContent("Workday");
    expect(acme.textContent).not.toMatch(/\bworkday\b/);
    expect(rowOf(GLOBEX.id)).toHaveTextContent("Rotate recommended");
    expect(rowOf(GLOBEX.id)).toHaveTextContent("sam@example.com · sam-g");
    expect(rowOf(INITECH.id)).toHaveTextContent("Hunter needs you to check this account");
    expect(rowOf(INITECH.id)).toHaveTextContent("No password stored");
    expect(inRow(INITECH.id).queryByRole("button", { name: /^Reveal/ })).toBeNull();
    expect(within(inForm().getByLabelText("Portal")).getByRole("option", { name: "Workday" })).toHaveValue("workday");
  });

  it("says so when the accounts cannot be loaded, and asks again", async () => {
    const { routes } = await open("/vault", { [LIST]: status(500), [STATUS]: automationStatus() });
    expect(await screen.findByText("Your portal accounts could not be loaded.")).toBeVisible();
    routes[LIST] = portalAccounts();
    await screen.findByRole("button", { name: "Try again" }).then((button) => button.click());
    expect(await screen.findByRole("note")).toBeVisible();
  });

  it("with no accounts: no Export, and the empty state opens the add form with the focus in it", async () => {
    const { user } = await openVault({ [LIST]: portalAccounts([]) });
    expect(screen.queryByRole("button", { name: "Export CSV" })).toBeNull();
    expect(screen.getByText("No portal accounts saved.")).toBeVisible();
    await user.click(screen.getByRole("button", { name: "Add a portal account" }));
    expect((addForm().closest("details") as HTMLDetailsElement).open).toBe(true);
    expect(inForm().getByLabelText("How")).toHaveFocus();
  });
});

describe("a reveal", () => {
  it("goes through the step-up, then the password is removed from the page at exactly 30 s", async () => {
    const { user, to } = await openVault({ [REVEAL]: inTurn(ASKS, revealed()), [STEP_UP]: GRANT });
    await user.click(screen.getByRole("button", { name: "Reveal the password for Acme Analytics" }));
    await user.type(stepUp().getByLabelText("Password"), "hunter2");
    stopTheClock();
    fireEvent.click(stepUp().getByRole("button", { name: "Confirm" }));
    await flush();
    expect(to(STEP_UP)[0]?.json).toEqual({ password: "hunter2" });
    expect(to(REVEAL)).toHaveLength(2);
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(inRow(ACME.id).getByText(SECRET)).toBeVisible();

    await tick(REMASK_MS - 1);
    expect(rowOf(ACME.id)).toHaveTextContent(SECRET);
    await tick(1);
    expect(rowOf(ACME.id)).toHaveTextContent("••••••");
    isGone(SECRET);
  });

  it('is announced "shown" once and "hidden again" once, with a countdown between that is seen and not heard', async () => {
    await openVault({ [REVEAL]: revealed() });
    const heard = listen();
    stopTheClock();
    fireEvent.click(screen.getByRole("button", { name: "Reveal the password for Acme Analytics" }));
    await flush();
    const countdown = inRow(ACME.id).getByText(/^Hides in/);
    expect(countdown).toHaveTextContent("Hides in 30 s");
    expect(countdown.closest('[role="status"], [role="alert"], [aria-live]')).toBeNull();
    await tick(1_000);
    expect(countdown).toHaveTextContent("Hides in 29 s");
    await tick(28_000);
    expect(countdown).toHaveTextContent("Hides in 1 s");
    expect(heard).toEqual([SAID.shown]);
    await tick(999);
    expect(rowOf(ACME.id)).toHaveTextContent(SECRET);
    await tick(1);
    isGone(SECRET);
    expect(heard).toEqual([SAID.shown, SAID.hidden]);
  });

  it("can be hidden at once, which gives the focus back to Reveal", async () => {
    const { user } = await openVault({ [REVEAL]: revealed() });
    const heard = listen();
    await user.click(screen.getByRole("button", { name: "Reveal the password for Acme Analytics" }));
    await user.click(await inRow(ACME.id).findByRole("button", { name: "Hide the password" }));
    isGone(SECRET);
    expect(screen.getByRole("button", { name: "Reveal the password for Acme Analytics" })).toHaveFocus();
    expect(heard).toEqual([SAID.shown, SAID.hidden]);
  });

  it("asks for no code when 2FA is off, and a cancelled step-up reveals nothing", async () => {
    const { user, to } = await openVault({ [REVEAL]: ASKS });
    await user.click(screen.getByRole("button", { name: "Reveal the password for Acme Analytics" }));
    expect(stepUp().queryByLabelText("6-digit code")).toBeNull();
    await user.click(stepUp().getByRole("button", { name: "Cancel" }));
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(to(STEP_UP)).toHaveLength(0);
    expect(rowOf(ACME.id)).toHaveTextContent("••••••");
  });

  it("shows a refusal on that account's row alone, and not in the live region", async () => {
    const { user } = await openVault({ [REVEAL]: status(429, "reveal_rate_limited") });
    const heard = listen();
    await user.click(screen.getByRole("button", { name: "Reveal the password for Acme Analytics" }));
    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(MESSAGES.reveal_rate_limited!);
    expect(alert.closest("li")).toBe(rowOf(ACME.id));
    expect(screen.getAllByRole("alert")).toHaveLength(1);
    expect(heard).toEqual([]);
  });

  it("that answers after the session ended shows nothing and says nothing", async () => {
    const late = later<unknown>();
    const { user } = await openVault({ [REVEAL]: () => late.answer });
    await user.click(screen.getByRole("button", { name: "Reveal the password for Acme Analytics" }));
    localStorage.removeItem("rj_access_token");
    fromAnotherTab("rj_access_token");
    await heading("Log in to use Hunter");
    late.give(revealed());
    await settle();
    isGone(SECRET);
    expect(document.body.textContent).not.toContain(SAID.shown);
  });
});

describe("adding an account", () => {
  const fill = async (user: Awaited<ReturnType<typeof openVault>>["user"], url: string) => {
    await user.click(screen.getByText("Add a portal account", { selector: "summary" }));
    await user.type(inForm().getByLabelText("Sign-in address"), url);
    await user.type(inForm().getByLabelText("Sign-in email"), "sam@example.com");
  };

  it("with a generated password: sends none, then shows it once, masked, with Show and Copy", async () => {
    const { user, to } = await openVault({ [ADD]: { account: ACME, generated_password: GENERATED } });
    const heard = listen();
    await fill(user, "https://acme.wd5.myworkdayjobs.com/login");
    await user.selectOptions(inForm().getByLabelText("How"), "generate");
    expect(inForm().queryByLabelText(/^Password/)).toBeNull();
    await user.click(inForm().getByRole("button", { name: "Save account" }));
    const once = within(await screen.findByRole("group", { name: "Generated password" }));
    expect(to(ADD)[0]?.json).toEqual({
      mode: "generate",
      vendor: "workday",
      login_url: "https://acme.wd5.myworkdayjobs.com/login",
      login_email: "sam@example.com",
    });
    const box = once.getByLabelText("Generated password");
    expect(box).toHaveAttribute("type", "password");
    expect(box).toHaveValue(GENERATED);
    expect(box).toHaveFocus();
    const show = once.getByRole("button", { name: "Show the generated password" });
    await user.click(show);
    expect(box).toHaveAttribute("type", "text");
    expect(show).toHaveAttribute("aria-pressed", "true");
    await user.click(once.getByRole("button", { name: "Copy the generated password" }));
    expect(await navigator.clipboard.readText()).toBe(GENERATED);
    expect(heard).toContain(SAID.copied);
    await user.click(once.getByRole("button", { name: "I have saved it" }));
    expect(screen.queryByRole("group", { name: "Generated password" })).toBeNull();
    isGone(GENERATED);
    expect(screen.getByRole("heading", { level: 2, name: /^Portal accounts/ })).toHaveFocus();
  });

  it("with a typed password: only through the step-up, and the field is empty before the request leaves", async () => {
    const fieldWhenSent: string[] = [];
    const { user, to } = await openVault({
      [ADD]: inTurn(ASKS, { account: ACME, generated_password: null }),
      [STEP_UP]: GRANT,
    });
    await fill(user, "https://acme.wd5.myworkdayjobs.com/login");
    await user.type(inForm().getByLabelText("Password"), TYPED);
    const original = globalThis.fetch;
    globalThis.fetch = (input, init) => {
      fieldWhenSent.push((inForm().getByLabelText("Password") as HTMLInputElement).value);
      return original(input, init);
    };
    await user.click(inForm().getByRole("button", { name: "Save account" }));
    await user.type(stepUp().getByLabelText("Password"), "pw");
    await user.click(stepUp().getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(to(ADD)).toHaveLength(2));
    expect(to(ADD)[1]?.json).toMatchObject({ mode: "import", password: TYPED });
    expect(fieldWhenSent.every((value) => value === "")).toBe(true);
    await waitFor(() => expect(screen.getByRole("status", { name: "Latest change" })).toHaveTextContent(SAID.saved));
    expect(inForm().getByLabelText("Password")).toHaveValue("");
    expect(inForm().getByLabelText("Sign-in address")).toHaveValue("");
    isGone(TYPED);
  });

  it("keeps no typed password once How turns to generate: back on import, the field is empty", async () => {
    const { user } = await openVault();
    await user.click(screen.getByText("Add a portal account", { selector: "summary" }));
    await user.type(inForm().getByLabelText("Password"), TYPED);
    await user.selectOptions(inForm().getByLabelText("How"), "generate");
    await user.selectOptions(inForm().getByLabelText("How"), "import");
    expect(inForm().getByLabelText("Password")).toHaveValue("");
    isGone(TYPED);
  });

  it("says nothing was saved when the step-up is cancelled", async () => {
    const { user } = await openVault({ [ADD]: ASKS });
    await fill(user, "https://acme.wd5.myworkdayjobs.com/login");
    await user.type(inForm().getByLabelText("Password"), TYPED);
    await user.click(inForm().getByRole("button", { name: "Save account" }));
    await user.click(stepUp().getByRole("button", { name: "Cancel" }));
    expect(await inForm().findByText(NOT_SAVED)).toBeVisible();
    expect(inForm().getByLabelText("Password")).toHaveValue("");
  });

  it("asks for a password, an https address and an email before anything is sent, in the form", async () => {
    const { user, to } = await openVault();
    await fill(user, "http://acme.example/login");
    await user.click(inForm().getByRole("button", { name: "Save account" }));
    expect(inForm().getByRole("alert")).toHaveTextContent("The sign-in address must be a full https link.");
    expect(inForm().getByLabelText("Sign-in address")).toHaveFocus();
    await user.clear(inForm().getByLabelText("Sign-in address"));
    await user.type(inForm().getByLabelText("Sign-in address"), "https://acme.example/login");
    await user.click(inForm().getByRole("button", { name: "Save account" }));
    expect(inForm().getByRole("alert")).toHaveTextContent("Enter the portal password, or choose to generate one.");
    expect(inForm().getByLabelText("Password")).toHaveFocus();
    expect(to(ADD)).toHaveLength(0);
  });

  it("lets an Oracle or MyGreenhouse import leave the password empty, and says why", async () => {
    const { user, to } = await openVault({ [ADD]: { account: INITECH, generated_password: null } });
    await fill(user, "https://initech.fa.oraclecloud.com/sign-in");
    expect(inForm().getByLabelText("Password")).toBeVisible();
    await user.selectOptions(inForm().getByLabelText("Portal"), "oracle");
    const password = inForm().getByLabelText("Password (optional)");
    expect(password).toHaveAccessibleDescription(/code sent to your email/);
    await user.click(inForm().getByRole("button", { name: "Save account" }));
    await waitFor(() => expect(to(ADD)).toHaveLength(1));
    expect(to(ADD)[0]?.json).not.toHaveProperty("password");
    expect(to(ADD)[0]?.json).toMatchObject({ vendor: "oracle", mode: "import" });
  });

  it("shows a refusal in the add form", async () => {
    const { user } = await openVault({ [ADD]: status(409, "duplicate_portal_account") });
    await fill(user, "https://acme.wd5.myworkdayjobs.com/login");
    await user.type(inForm().getByLabelText("Password"), TYPED);
    await user.click(inForm().getByRole("button", { name: "Save account" }));
    expect(await inForm().findByRole("alert")).toBeVisible();
    expect(rowOf(ACME.id).querySelector('[role="alert"]')).toBeNull();
  });
});

describe("rotating a password", () => {
  const openRotate = async (answers: Parameters<typeof open>[1] = {}) => {
    const page = await openVault(answers);
    await page.user.click(screen.getByRole("button", { name: "Rotate the password for Acme Analytics" }));
    return { ...page, form: within(screen.getByRole("form", { name: "Rotate the password for Acme Analytics" })) };
  };

  it("to a generated one, shown once as the new password", async () => {
    const { user, to, form } = await openRotate({ [ROTATE]: { account: ACME, generated_password: GENERATED } });
    expect(form.getByLabelText("Rotate")).toHaveFocus();
    await user.click(form.getByRole("button", { name: "Rotate" }));
    const once = within(await screen.findByRole("group", { name: "New password" }));
    expect(to(ROTATE)[0]?.json).toEqual({ mode: "generate" });
    expect(once.getByLabelText("Generated password")).toHaveValue(GENERATED);
    expect(screen.queryByRole("form", { name: /^Rotate/ })).toBeNull();
  });

  it("to a typed one: asks for it on the row, sends it once through the step-up and empties the field", async () => {
    const { user, to, form } = await openRotate({
      [ROTATE]: inTurn(ASKS, { account: ACME, generated_password: null }),
      [STEP_UP]: GRANT,
    });
    await user.selectOptions(form.getByLabelText("Rotate"), "import");
    await user.click(form.getByRole("button", { name: "Rotate" }));
    expect(inRow(ACME.id).getByRole("alert")).toHaveTextContent(ROTATE_MISSING);
    expect(form.getByLabelText("New password")).toHaveFocus();
    expect(to(ROTATE)).toHaveLength(0);
    await user.type(form.getByLabelText("New password"), TYPED);
    await user.click(form.getByRole("button", { name: "Rotate" }));
    expect(form.getByLabelText("New password")).toHaveValue("");
    await user.type(stepUp().getByLabelText("Password"), "pw");
    await user.click(stepUp().getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(to(ROTATE)).toHaveLength(2));
    expect(to(ROTATE)[1]?.json).toEqual({ mode: "import", password: TYPED });
    await waitFor(() => expect(screen.queryByRole("form", { name: /^Rotate/ })).toBeNull());
    expect(screen.getByRole("button", { name: "Rotate the password for Acme Analytics" })).toHaveFocus();
    isGone(TYPED);
  });

  it("keeps no typed password once the mode turns to generate: back on import, the field is empty", async () => {
    const { user, form } = await openRotate();
    await user.selectOptions(form.getByLabelText("Rotate"), "import");
    await user.type(form.getByLabelText("New password"), TYPED);
    await user.selectOptions(form.getByLabelText("Rotate"), "generate");
    await user.selectOptions(form.getByLabelText("Rotate"), "import");
    expect(form.getByLabelText("New password")).toHaveValue("");
    isGone(TYPED);
  });

  it("shows a refusal on its row", async () => {
    const { user, form } = await openRotate({ [ROTATE]: status(429, "rotate_rate_limited") });
    await user.click(form.getByRole("button", { name: "Rotate" }));
    expect((await inRow(ACME.id).findByRole("alert")).closest("li")).toBe(rowOf(ACME.id));
  });
});

describe("forgetting an account", () => {
  it("asks first, and Cancel sends nothing", async () => {
    const { user, to } = await openVault({ [FORGET]: new Response(null, { status: 204 }) });
    await user.click(screen.getByRole("button", { name: "Forget Acme Analytics" }));
    expect(question("Forget Acme Analytics?").getByText(/account on the employer's site is not touched/)).toBeVisible();
    await user.click(question("Forget Acme Analytics?").getByRole("button", { name: "Cancel" }));
    expect(to(FORGET)).toHaveLength(0);
    expect(rowOf(ACME.id)).not.toBeNull();
  });

  it("removes the row once confirmed, and gives the focus to the list", async () => {
    const { user, to, routes } = await openVault({ [FORGET]: new Response(null, { status: 204 }) });
    await user.click(screen.getByRole("button", { name: "Forget Acme Analytics" }));
    routes[LIST] = portalAccounts(ACCOUNTS.slice(1));
    await user.click(question("Forget Acme Analytics?").getByRole("button", { name: "Forget account" }));
    await waitFor(() => expect(rowOf(ACME.id)).toBeNull());
    expect(to(FORGET)).toHaveLength(1);
    expect(screen.getByRole("status", { name: "Latest change" })).toHaveTextContent(SAID.forgotten);
    await waitFor(() => expect(screen.getByRole("heading", { level: 2, name: /^Portal accounts/ })).toHaveFocus());
  });

  it("shows a refusal on its row", async () => {
    const { user } = await openVault({ [FORGET]: status(404, "not_found") });
    await user.click(screen.getByRole("button", { name: "Forget Acme Analytics" }));
    await user.click(question("Forget Acme Analytics?").getByRole("button", { name: "Forget account" }));
    expect((await screen.findByRole("alert")).closest("li")).toBe(rowOf(ACME.id));
  });
});

describe("the export", () => {
  const saving = () => {
    const names: string[] = [];
    const files: Blob[] = [];
    vi.spyOn(URL, "createObjectURL").mockImplementation((file) => {
      files.push(file as Blob);
      return "blob:file";
    });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      names.push(this.download);
    });
    return { names, files };
  };
  const csv = () => new Response("vendor,password\nworkday,x", { headers: { "Content-Type": "text/csv" } });

  it("asks first, and Cancel sends nothing and asks for no step-up", async () => {
    const { user, to } = await openVault({ [EXPORT]: ASKS });
    await user.click(screen.getByRole("button", { name: "Export CSV" }));
    const asked = question("Export your portal passwords?");
    expect(asked.getByText(/plain text/)).toBeVisible();
    expect(screen.queryByRole("dialog", { name: "Confirm it is you" })).toBeNull();
    await user.click(asked.getByRole("button", { name: "Cancel" }));
    expect(to(EXPORT)).toHaveLength(0);
    expect(to(STEP_UP)).toHaveLength(0);
  });

  it("downloads the file through the step-up, then warns that it holds passwords in plain text", async () => {
    const { names, files } = saving();
    const { user, to } = await openVault({ [EXPORT]: inTurn(ASKS, csv()), [STEP_UP]: GRANT });
    await user.click(screen.getByRole("button", { name: "Export CSV" }));
    await user.click(question("Export your portal passwords?").getByRole("button", { name: "Export passwords" }));
    await user.type(stepUp().getByLabelText("Password"), "pw");
    await user.click(stepUp().getByRole("button", { name: "Confirm" }));
    expect(await screen.findByText(EXPORTED)).toBeVisible();
    expect(to(EXPORT)).toHaveLength(2);
    expect(names).toEqual([EXPORT_FILE]);
    expect(files[0]?.type).toBe("text/csv");
    expect(document.body.innerHTML).not.toContain("workday,x");
  });

  it("downloads nothing when the session ended meanwhile", async () => {
    const { names } = saving();
    const late = later<Response>();
    const { user } = await openVault({ [EXPORT]: () => late.answer });
    await user.click(screen.getByRole("button", { name: "Export CSV" }));
    await user.click(question("Export your portal passwords?").getByRole("button", { name: "Export passwords" }));
    localStorage.removeItem("rj_access_token");
    fromAnotherTab("rj_access_token");
    await heading("Log in to use Hunter");
    late.give(csv());
    await settle();
    expect(names).toEqual([]);
  });

  it("shows a refusal by the Export button", async () => {
    const { user } = await openVault({ [EXPORT]: status(429, "export_rate_limited") });
    await user.click(screen.getByRole("button", { name: "Export CSV" }));
    await user.click(question("Export your portal passwords?").getByRole("button", { name: "Export passwords" }));
    const alert = await screen.findByRole("alert");
    expect(alert.closest("[data-export]")).not.toBeNull();
    expect(alert.closest("li")).toBeNull();
  });
});
