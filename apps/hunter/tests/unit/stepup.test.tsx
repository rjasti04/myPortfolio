import { type QueryClient, useMutation, useQueryClient } from "@tanstack/react-query";
import { fireEvent, render, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { HunterError, messageOf, request } from "@/api/client";
import { SessionGate } from "@/app/session";
import { StepUps, useStepUp } from "@/app/stepup";
import { user } from "../stand-in";
import { fromAnotherTab, heading, later, logIn, screen, serve, settle, status, waitFor } from "./page";

/* R33: the step-up, ported from `frontend/js/hunter/hunter-stepup.js` and its test. A sensitive action
   the server refuses with 403 `step_up_required` asks for the password, and the code where
   two-step login is on, then runs once more. */

const PASSWORD = "correct horse battery staple";
const GRANT = { step_up_expires_at: "2026-12-23T09:05:00Z", max_age_seconds: 300 };
const ASKS = status(403, "step_up_required");
const RESUME = "POST /hunter/automation/resume";
const CONFIRM = "POST /hunter/automation/confirm";
const STEP_UP = "POST /hunter/step-up";

/** Each answer in turn, the last one for good. */
const inTurn = (...answers: unknown[]) => {
  let at = 0;
  return () => answers[Math.min(at++, answers.length - 1)];
};

let client: QueryClient | null = null;

/** Two actions that need the password, as a page has them. */
function Actions() {
  client = useQueryClient();
  const withStepUp = useStepUp();
  const resume = useMutation({
    mutationFn: () => withStepUp(() => request("/automation/resume", { method: "POST" })),
  });
  const confirm = useMutation({
    mutationFn: () => withStepUp(() => request("/automation/confirm", { method: "POST" })),
  });
  const said = (action: typeof resume, done: string) =>
    action.error ? messageOf(action.error) : action.data ? (action.data.isDone ? done : `Not ${done}`) : "";
  return (
    <main>
      <h1>Actions</h1>
      <button onClick={() => resume.mutate()}>Resume</button>
      <button onClick={() => confirm.mutate()}>Confirm again</button>
      <p data-testid="resume">{said(resume, "resumed")}</p>
      <p data-testid="confirm">{said(confirm, "confirmed")}</p>
    </main>
  );
}

function mount(answers: Parameters<typeof serve>[0] = {}, { hasCode = false } = {}) {
  logIn();
  const api = serve({ "GET /auth/me": user({ is_totp_enabled: hasCode }), ...answers });
  render(
    <SessionGate>
      <StepUps>
        <Actions />
      </StepUps>
    </SessionGate>,
  );
  return { ...api, user: userEvent.setup() };
}

const dialog = () => screen.getByRole("dialog", { name: "Confirm it is you" });
const inDialog = () => within(dialog());
const said = (what: "resume" | "confirm") => screen.getByTestId(what);

describe("a sensitive action", () => {
  it("asks for the password on step_up_required, and runs once more with the grant", async () => {
    const { user: person, to } = mount({ [RESUME]: inTurn(ASKS, { paused_at: null }), [STEP_UP]: GRANT });
    await person.click(await screen.findByRole("button", { name: "Resume" }));

    expect(inDialog().getByText("Enter your account password to continue.")).toBeVisible();
    expect(inDialog().queryByLabelText("6-digit code")).toBeNull();
    const password = inDialog().getByLabelText("Password");
    await waitFor(() => expect(password).toHaveFocus());
    expect(password).toHaveAttribute("autocomplete", "current-password");

    await person.type(password, PASSWORD);
    await person.click(inDialog().getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(said("resume")).toHaveTextContent("resumed"));
    expect(said("resume")).not.toHaveTextContent("Not");
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(to(STEP_UP).map(({ json }) => json)).toEqual([{ password: PASSWORD }]);
    expect(to(RESUME)).toHaveLength(2);
  });

  it("asks for the code too when two-step login is on, and checks both before sending", async () => {
    const { user: person, to } = mount(
      { [RESUME]: inTurn(ASKS, { paused_at: null }), [STEP_UP]: GRANT },
      { hasCode: true },
    );
    await person.click(await screen.findByRole("button", { name: "Resume" }));
    expect(
      inDialog().getByText("Enter your account password and the 6-digit code from your authenticator app."),
    ).toBeVisible();

    await person.click(inDialog().getByRole("button", { name: "Confirm" }));
    expect(inDialog().getByRole("alert")).toHaveTextContent("Enter your password.");
    expect(inDialog().getByLabelText("Password")).toHaveFocus();

    await person.type(inDialog().getByLabelText("Password"), PASSWORD);
    const code = inDialog().getByLabelText("6-digit code");
    expect(code).toHaveAttribute("inputmode", "numeric");
    expect(code).toHaveAttribute("autocomplete", "one-time-code");
    await person.type(code, "12345");
    await person.click(inDialog().getByRole("button", { name: "Confirm" }));
    expect(inDialog().getByRole("alert")).toHaveTextContent("Enter the 6-digit code.");
    expect(code).toHaveFocus();
    expect(to(STEP_UP)).toEqual([]);

    await person.type(code, "6");
    await person.click(inDialog().getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(to(RESUME)).toHaveLength(2));
    expect(to(STEP_UP).map(({ json }) => json)).toEqual([{ password: PASSWORD, code: "123456" }]);
  });

  it("is not done on Cancel or Escape, and nothing is sent again", async () => {
    const { user: person, to } = mount({ [RESUME]: ASKS, [CONFIRM]: ASKS });
    await person.click(await screen.findByRole("button", { name: "Resume" }));
    await person.click(inDialog().getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(said("resume")).toHaveTextContent("Not resumed"));
    expect(screen.queryByRole("dialog")).toBeNull();

    await person.click(screen.getByRole("button", { name: "Confirm again" }));
    // The browser's own Escape on a modal dialog.
    fireEvent(dialog(), new Event("cancel", { cancelable: true }));
    await waitFor(() => expect(said("confirm")).toHaveTextContent("Not confirmed"));
    expect(to(RESUME)).toHaveLength(1);
    expect(to(CONFIRM)).toHaveLength(1);
    expect(to(STEP_UP)).toEqual([]);
  });

  it("opens one dialog at a time: a newer one replaces the one before, which is not done", async () => {
    const { user: person, to } = mount({ [RESUME]: ASKS, [CONFIRM]: inTurn(ASKS, {}), [STEP_UP]: GRANT });
    await person.click(await screen.findByRole("button", { name: "Resume" }));
    await person.type(inDialog().getByLabelText("Password"), "typed for the first");
    await person.click(screen.getByRole("button", { name: "Confirm again" }));

    await waitFor(() => expect(said("resume")).toHaveTextContent("Not resumed"));
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    // A new dialog: nothing typed in the one before is in it.
    expect(inDialog().getByLabelText("Password")).toHaveValue("");

    await person.type(inDialog().getByLabelText("Password"), PASSWORD);
    await person.click(inDialog().getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(said("confirm")).toHaveTextContent("confirmed"));
    expect(to(RESUME)).toHaveLength(1);
    expect(to(CONFIRM)).toHaveLength(2);
  });

  it("keeps the dialog while the confirmation is on its way, so no grant is made behind a Cancel", async () => {
    const grant = later<unknown>();
    const { user: person } = mount({ [RESUME]: inTurn(ASKS, {}), [STEP_UP]: () => grant.answer });
    await person.click(await screen.findByRole("button", { name: "Resume" }));
    await person.type(inDialog().getByLabelText("Password"), PASSWORD);
    await person.click(inDialog().getByRole("button", { name: "Confirm" }));
    await settle();

    await person.click(inDialog().getByRole("button", { name: "Cancel" }));
    fireEvent(dialog(), new Event("cancel", { cancelable: true }));
    await person.click(inDialog().getByRole("button", { name: "Close" }));
    await settle();
    expect(dialog()).toBeVisible();
    expect(said("resume")).toHaveTextContent("");

    grant.give(GRANT);
    await waitFor(() => expect(said("resume")).toHaveTextContent("resumed"));
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("lets no newer step-up replace one whose confirmation is on its way, so its grant goes to its own action", async () => {
    const grant = later<unknown>();
    const { user: person, to } = mount({
      [RESUME]: inTurn(ASKS, {}),
      [CONFIRM]: ASKS,
      [STEP_UP]: () => grant.answer,
    });
    await person.click(await screen.findByRole("button", { name: "Resume" }));
    await person.type(inDialog().getByLabelText("Password"), PASSWORD);
    await person.click(inDialog().getByRole("button", { name: "Confirm" }));
    await settle();

    await person.click(screen.getByRole("button", { name: "Confirm again" }));
    await waitFor(() => expect(said("confirm")).toHaveTextContent("Not confirmed"));
    expect(screen.getAllByRole("dialog")).toHaveLength(1);
    expect(inDialog().getByLabelText("Password")).toHaveValue(PASSWORD);

    grant.give(GRANT);
    await waitFor(() => expect(said("resume")).toHaveTextContent("resumed"));
    expect(said("resume")).not.toHaveTextContent("Not");
    expect(to(STEP_UP)).toHaveLength(1);
    expect(to(RESUME)).toHaveLength(2);
    expect(to(CONFIRM)).toHaveLength(1);
  });

  it("opens again when the browser closes it during the confirmation, and a refusal empties the code too", async () => {
    const refused = later<unknown>();
    const { user: person, to } = mount({ [RESUME]: ASKS, [STEP_UP]: () => refused.answer }, { hasCode: true });
    await person.click(await screen.findByRole("button", { name: "Resume" }));
    await person.type(inDialog().getByLabelText("Password"), PASSWORD);
    await person.type(inDialog().getByLabelText("6-digit code"), "123456");
    await person.click(inDialog().getByRole("button", { name: "Confirm" }));
    await settle();

    // A second Escape: the browser closes a modal dialog itself.
    const node = dialog() as HTMLDialogElement;
    node.close();
    fireEvent(node, new Event("close"));
    expect(node.open).toBe(true);

    refused.give(status(400, "Invalid 2FA code"));
    expect(await inDialog().findByRole("alert")).toHaveTextContent("That password or code was not accepted.");
    expect(inDialog().getByLabelText("Password")).toHaveValue("");
    expect(inDialog().getByLabelText("6-digit code")).toHaveValue("");
    expect(to(RESUME)).toHaveLength(1);
  });

  it("says to log in again when the session the grant was for has ended", async () => {
    const { user: person } = mount({ [RESUME]: ASKS, [STEP_UP]: ASKS });
    await person.click(await screen.findByRole("button", { name: "Resume" }));
    await person.type(inDialog().getByLabelText("Password"), PASSWORD);
    await person.click(inDialog().getByRole("button", { name: "Confirm" }));
    expect(await inDialog().findByRole("alert")).toHaveTextContent(
      "Your session has ended. Log in again, then try once more.",
    );
  });

  it("says a refused password in words, empties the field, and lets Cancel work again", async () => {
    const { user: person, to } = mount({ [RESUME]: ASKS, [STEP_UP]: status(400, "Incorrect current password") });
    await person.click(await screen.findByRole("button", { name: "Resume" }));
    await person.type(inDialog().getByLabelText("Password"), "wrong");
    await person.click(inDialog().getByRole("button", { name: "Confirm" }));
    expect(await inDialog().findByRole("alert")).toHaveTextContent("That password or code was not accepted.");
    expect(inDialog().getByLabelText("Password")).toHaveValue("");
    expect(inDialog().getByLabelText("Password")).toHaveFocus();

    await person.click(inDialog().getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(said("resume")).toHaveTextContent("Not resumed"));
    expect(to(RESUME)).toHaveLength(1);
  });

  it("says that two-step login is not set up, and does not take the page away", async () => {
    const { user: person, to } = mount({ [RESUME]: ASKS, [STEP_UP]: status(403, "totp_required_for_step_up") });
    await person.click(await screen.findByRole("button", { name: "Resume" }));
    await person.type(inDialog().getByLabelText("Password"), PASSWORD);
    await person.click(inDialog().getByRole("button", { name: "Confirm" }));
    expect(await inDialog().findByRole("alert")).toHaveTextContent(
      "Two-factor authentication (2FA) is required. Please enable 2FA in Account Settings.",
    );
    await settle();
    expect(screen.getByRole("heading", { level: 1, name: "Actions" })).toBeVisible();
    expect(to("GET /auth/me")).toHaveLength(1);
    expect(to(RESUME)).toHaveLength(1);
  });

  it("goes to the gate when the step-up itself is refused for want of access", async () => {
    const { user: person, to } = mount({ [RESUME]: ASKS, [STEP_UP]: status(403, "not_staff") });
    await person.click(await screen.findByRole("button", { name: "Resume" }));
    await person.type(inDialog().getByLabelText("Password"), PASSWORD);
    await person.click(inDialog().getByRole("button", { name: "Confirm" }));
    expect(await heading("This account cannot use Hunter")).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(to("GET /auth/me")).toHaveLength(2);
    expect(to(RESUME)).toHaveLength(1);
  });

  it("closes with the session, and sends nothing more", async () => {
    const { user: person, to } = mount({ [RESUME]: inTurn(ASKS, {}), [STEP_UP]: GRANT });
    await person.click(await screen.findByRole("button", { name: "Resume" }));
    await person.type(inDialog().getByLabelText("Password"), PASSWORD);
    localStorage.clear();
    fromAnotherTab(null);
    expect(await heading("Log in to use Hunter")).toBeVisible();
    expect(screen.queryByRole("dialog")).toBeNull();
    expect(to(STEP_UP)).toEqual([]);
    expect(to(RESUME)).toHaveLength(1);
  });

  it("keeps the password and the code nowhere but in the dialog", async () => {
    const { user: person } = mount({ [RESUME]: inTurn(ASKS, {}, ASKS, {}), [STEP_UP]: GRANT }, { hasCode: true });
    await person.click(await screen.findByRole("button", { name: "Resume" }));
    await person.type(inDialog().getByLabelText("Password"), PASSWORD);
    await person.type(inDialog().getByLabelText("6-digit code"), "246810");
    await person.click(inDialog().getByRole("button", { name: "Confirm" }));
    await waitFor(() => expect(said("resume")).toHaveTextContent("resumed"));

    const kept = [
      JSON.stringify({ ...localStorage }),
      JSON.stringify({ ...sessionStorage }),
      window.location.href,
      JSON.stringify(
        client
          ?.getQueryCache()
          .getAll()
          .map(({ queryKey, state }) => [queryKey, state.data]),
      ),
      JSON.stringify(
        client
          ?.getMutationCache()
          .getAll()
          .map(({ state }) => [state.variables, state.data]),
      ),
    ].join("\n");
    expect(kept).not.toContain(PASSWORD);
    expect(kept).not.toContain("246810");

    // Asked again, the dialog starts empty.
    await person.click(screen.getByRole("button", { name: "Resume" }));
    expect(inDialog().getByLabelText("Password")).toHaveValue("");
    expect(inDialog().getByLabelText("6-digit code")).toHaveValue("");
  });
});

describe("a refusal that is about the step-up", () => {
  it("does not take Hunter away, where any other 403 does", () => {
    expect(new HunterError(403, "step_up_required", true).isDenied).toBe(false);
    expect(new HunterError(403, "totp_required_for_step_up", true).isDenied).toBe(false);
    expect(new HunterError(403, "not_staff", true).isDenied).toBe(true);
    expect(new HunterError(403, "totp_required_for_step_up", true).message).toBe(
      "Two-factor authentication (2FA) is required. Set up 2FA in Account Settings first.",
    );
  });
});
