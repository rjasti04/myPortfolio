import { ACCESS_TOKEN_KEY } from "@shared/auth/tokens.ts";
import { act, fireEvent, screen, waitFor } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { accountView, showPanel } from "@/features/account/view";
import {
  alertText,
  answers,
  byId,
  dialogName,
  field,
  late,
  NEEDS_CODE,
  openSignIn,
  PAIR,
  panel,
  refuse,
  sentTo,
  STRONG,
  submit,
  toasts,
  userButton,
} from "./page";

describe("signing in", () => {
  const CREDENTIALS = { "Email or username": "ann", Password: "secret" };

  it("signs in, says so, and leaves the account menu with the focus and the form empty", async () => {
    answers["POST /auth/login"] = PAIR;
    const user = await openSignIn();
    expect(dialogName()).toBe("Sign in");
    expect(field("Email or username")).toHaveFocus();
    await submit(user, CREDENTIALS);

    expect(await userButton()).toHaveFocus();
    expect(dialogName()).toBeNull();
    expect(toasts()).toEqual(["Signed in."]);
    expect(sentTo("POST /auth/login")).toEqual([{ identifier: "ann", password: "secret" }]);
    expect(localStorage.getItem(ACCESS_TOKEN_KEY)).toBe("access");
    expect(byId<HTMLInputElement>("login-password").value).toBe("");
  });

  it("says why it was refused, and lets the visitor try again", async () => {
    answers["POST /auth/login"] = refuse(401, "Incorrect email, username or password.");
    const user = await openSignIn();
    await submit(user, CREDENTIALS);
    await waitFor(() => expect(alertText()).toBe("Incorrect email, username or password."));
    expect(field("Password").value).toBe("secret");
    expect(byId("login-form").querySelector('[type="submit"]')).toBeEnabled();
    expect(byId("login-resend-verification")).toBeNull();
  });

  it("offers a new link to an address that was never confirmed, without saying whether it exists", async () => {
    answers["POST /auth/login"] = refuse(403, "Confirm your email address first.");
    answers["POST /auth/resend-verification"] = refuse(500, "broken");
    const user = await openSignIn();
    await submit(user, { ...CREDENTIALS, "Email or username": "ann@example.com" });
    await user.click(await screen.findByRole("button", { name: "Send me a new confirmation link" }));
    expect(await screen.findByText("If that address needs confirming, a new link is on its way.")).toBeVisible();
    expect(sentTo("POST /auth/resend-verification")).toEqual([{ email: "ann@example.com" }]);
  });

  it("does not offer one for a username", async () => {
    answers["POST /auth/login"] = refuse(403, "Confirm your email address first.");
    const user = await openSignIn();
    await submit(user, CREDENTIALS);
    await waitFor(() => expect(alertText()).toBe("Confirm your email address first."));
    expect(byId("login-resend-verification")).toBeNull();
  });
});

describe("the second step of signing in", () => {
  const CODE = "6-digit code or recovery code";

  async function openSecondStep() {
    answers["POST /auth/login"] = NEEDS_CODE;
    const user = await openSignIn();
    await submit(user, { "Email or username": "ann", Password: "secret" });
    await waitFor(() => expect(field(CODE)).toHaveFocus());
    return user;
  }

  it.each([
    ["an authenticator code", "123456"],
    ["a recovery code", "abcde-12345"],
  ])("takes %s", async (_, code) => {
    answers["POST /auth/2fa/verify"] = PAIR;
    const user = await openSecondStep();
    await submit(user, { [CODE]: code });
    expect(await userButton()).toBeVisible();
    expect(sentTo("POST /auth/2fa/verify")).toEqual([{ pre_auth_token: "first-step", code }]);
    // Whoever signs in next at this screen must not find it.
    expect(byId<HTMLInputElement>("login-password").value).toBe("");
  });

  it("does not spend the first step on a code that cannot be right", async () => {
    const user = await openSecondStep();
    await submit(user, { [CODE]: "12345" });
    expect(alertText()).toBe("Enter the 6-digit code from your authenticator, or a recovery code.");
    expect(field(CODE)).toHaveFocus();
    expect(field(CODE)).toBeInvalid();
    expect(sentTo("POST /auth/2fa/verify")).toEqual([]);
  });

  it("starts again after a wrong code, with the password still there", async () => {
    answers["POST /auth/2fa/verify"] = refuse(401, "Invalid 2FA code.");
    const user = await openSecondStep();
    await submit(user, { [CODE]: "123456" });
    await waitFor(() => expect(dialogName()).toBe("Sign in"));
    expect(alertText()).toBe("Invalid 2FA code. Sign in again.");
    expect(field("Password").value).toBe("secret");
    expect(accountView().state.token).toBeUndefined();
  });

  it("is not asked for once the visitor has left", async () => {
    const reply = late(NEEDS_CODE);
    answers["POST /auth/login"] = reply.answer;
    const user = await openSignIn();
    await submit(user, { "Email or username": "ann", Password: "secret" });
    await user.keyboard("{Escape}");
    await reply.arrive();
    expect(dialogName()).toBeNull();
    expect(accountView().state).toEqual({});
  });

  it("leaves another panel alone when the code is refused late", async () => {
    let refuseNow = () => {};
    answers["POST /auth/2fa/verify"] = () =>
      new Promise((resolve) => {
        refuseNow = () => resolve(refuse(401, "Invalid 2FA code.")());
      });
    const user = await openSecondStep();
    await submit(user, { [CODE]: "123456" });
    await user.click(panel().getByRole("button", { name: "Back to sign in" }));
    await act(async () => refuseNow());
    expect(dialogName()).toBe("Sign in");
    expect(alertText()).toBe("");
  });

  it("leaves no password behind when it is given up", async () => {
    const user = await openSecondStep();
    await user.type(field(CODE), "abcde-1");
    await user.keyboard("{Escape}");
    await user.click(byId("nav-login-btn"));
    expect(field("Password").value).toBe("");
    expect(byId<HTMLInputElement>("2fa-verify-code").value).toBe("");
    // The rest is still there for whoever comes back to it.
    expect(field("Email or username").value).toBe("ann");
  });

  it("forgets the first step when the visitor goes back", async () => {
    const user = await openSecondStep();
    await user.click(panel().getByRole("button", { name: "Back to sign in" }));
    expect(byId<HTMLInputElement>("2fa-pre-auth-token-input").value).toBe("");
  });
});

describe("creating an account", () => {
  const FIELDS = { Email: "ann@example.com", Password: STRONG, "Confirm password": STRONG };

  async function openRegister() {
    answers["GET /auth/username-available?u=ann"] = { available: true };
    answers["POST /auth/register"] = { message: "ok" };
    const user = await openSignIn();
    await user.click(screen.getByRole("tab", { name: "Create account" }));
    return user;
  }

  it("promises no more than the server says, offers the link again, and signs nobody in", async () => {
    const user = await openRegister();
    expect(field("Username")).toHaveFocus();
    await submit(user, { Username: "Ann", ...FIELDS });
    expect(await screen.findByText(/^Check your inbox\. A new address gets a confirmation link/)).toBeVisible();
    expect(sentTo("POST /auth/register")).toEqual([{ email: "ann@example.com", password: STRONG, username: "ann" }]);
    expect(field("Password").value).toBe("");
    expect(byId("register-username-feedback")).toBeEmptyDOMElement();
    expect(localStorage.getItem(ACCESS_TOKEN_KEY)).toBeNull();

    await user.click(screen.getByRole("button", { name: "Send me a new confirmation link" }));
    await waitFor(() => expect(sentTo("POST /auth/resend-verification")).toEqual([{ email: "ann@example.com" }]));
  });

  it("explains a password it cannot take when the form is sent, not with a dead button", async () => {
    const user = await openRegister();
    const button = byId("register-submit-btn");
    expect(button).toBeEnabled();
    expect(button).toHaveAttribute("aria-disabled", "true");
    await submit(user, { Username: "ann", ...FIELDS, Password: "short", "Confirm password": "short" });
    expect(alertText()).toBe("Your password needs at least 8 characters, an uppercase letter, a number and a symbol.");
    expect(field("Password")).toHaveFocus();
    await submit(user, { Password: STRONG, "Confirm password": `${STRONG}!` });
    expect(alertText()).toBe("The two passwords do not match.");
    expect(sentTo("POST /auth/register")).toEqual([]);
    await user.type(field("Password"), "!");
    expect(button).toHaveAttribute("aria-disabled", "false");
  });

  it("shows how strong the password is while it is typed", async () => {
    const user = await openRegister();
    const strength = byId("pw-strength-text");
    expect(strength).toBeEmptyDOMElement();
    for (const [text, name] of [
      ["a", "Weak"],
      ["bcdefghI9", "Medium"],
      ["!", "Strong"],
    ] as const) {
      await user.type(field("Password"), text);
      expect(strength).toHaveTextContent(`Strength: ${name}`);
      expect(byId("pw-strength-bar")).toHaveClass(name.toLowerCase());
    }
    expect(byId("pw-checklist").querySelectorAll(".valid")).toHaveLength(4);
    await user.type(field("Confirm password"), "a");
    expect(byId("confirm-match-text")).toHaveTextContent("Passwords do not match");
  });

  it("says whether the username is free, once the visitor stops typing", async () => {
    const user = await openRegister();
    answers["GET /auth/username-available?u=anna"] = { available: false, reason: "Username is taken." };
    const feedback = byId("register-username-feedback");
    await user.type(field("Username"), "an");
    expect(feedback).toHaveTextContent("3–30 characters required.");
    await user.type(field("Username"), "n");
    expect(feedback).toHaveTextContent("Checking availability...");
    await waitFor(() => expect(feedback).toHaveTextContent("Username is available!"));
    await user.type(field("Username"), "a");
    await waitFor(() => expect(feedback).toHaveTextContent("Username is taken."));
    expect(feedback).toHaveClass("field-feedback--taken");
    await user.type(field("Username"), "!");
    expect(feedback).toHaveTextContent("Must start with a letter/number");
  });

  it("shows only the answer for the name in the field", async () => {
    const user = await openRegister();
    let answerFirst = (_: Response) => {};
    answers["GET /auth/username-available?u=ann"] = () => new Promise<Response>((resolve) => (answerFirst = resolve));
    answers["GET /auth/username-available?u=anna"] = { available: false, reason: "Username is taken." };
    await user.type(field("Username"), "ann");
    await waitFor(() => expect(sentTo("GET /auth/username-available?u=ann")).toHaveLength(1));
    await user.type(field("Username"), "a");
    await screen.findByText("Username is taken.");
    await act(async () => answerFirst(new Response(JSON.stringify({ available: true }))));
    expect(byId("register-username-feedback")).toHaveTextContent("Username is taken.");
  });
});

describe("a forgotten password", () => {
  it.each([
    ["Forgot password?", "forgot-password", "If that email has an account, a reset link is on its way."],
    ["Email me a sign-in link", "magic-link/request", "If that email has an account, a sign-in link is on its way."],
  ])("%s: mails a link, and does not say whether the address has an account", async (link, path, text) => {
    answers[`POST /auth/${path}`] = { message: "ok" };
    const user = await openSignIn();
    await user.click(panel().getByRole("button", { name: link }));
    expect(field("Email")).toHaveFocus();
    await submit(user, { Email: "ann@example.com" });
    expect(await screen.findByText(text)).toBeVisible();
    expect(sentTo(`POST /auth/${path}`)).toEqual([{ email: "ann@example.com" }]);
    expect(field("Email").value).toBe("");

    await user.click(panel().getByRole("button", { name: "Back to sign in" }));
    expect(field("Email or username")).toHaveFocus();
    await user.click(panel().getByRole("button", { name: link }));
    expect(screen.queryByText(text)).toBeNull();
  });
});

describe("the dialog", () => {
  const clickBackdrop = () => {
    fireEvent.pointerDown(byId("auth-modal"));
    fireEvent.click(byId("auth-modal"));
  };

  it("moves between its tabs with the arrow keys, and keeps the focus on them", async () => {
    const user = await openSignIn();
    const signIn = screen.getByRole("tab", { name: "Sign in" });
    const create = screen.getByRole("tab", { name: "Create account" });
    act(() => signIn.focus());
    await user.keyboard("{ArrowRight}");
    expect(create).toHaveFocus();
    expect(create).toHaveAttribute("aria-selected", "true");
    expect(signIn).toHaveAttribute("tabindex", "-1");
    expect(dialogName()).toBe("Create an account");
    await user.keyboard("{Home}");
    expect(signIn).toHaveFocus();
  });

  it("does not lose a half-filled form to a click beside it", async () => {
    const user = await openSignIn();
    await user.type(field("Email or username"), "ann");
    clickBackdrop();
    expect(dialogName()).toBe("Sign in");
    await user.clear(field("Email or username"));
    clickBackdrop();
    expect(dialogName()).toBeNull();
    expect(byId("nav-login-btn")).toHaveFocus();
  });

  it("forgets a new password when it closes, and what it said about it", async () => {
    const user = await openSignIn();
    await user.click(screen.getByRole("tab", { name: "Create account" }));
    await user.type(field("Email"), "ann@example.com");
    await user.type(field("Password"), STRONG);
    // Not hidden behind dots at that moment either.
    await user.click(panel().getAllByRole("button", { name: "Show password" })[0] as HTMLElement);
    expect(byId("pw-strength-text")).toHaveTextContent("Strength: Strong");
    await user.keyboard("{Escape}");
    act(() => void showPanel("register"));
    expect(field("Password").value).toBe("");
    expect(byId("pw-strength-text")).toBeEmptyDOMElement();
    expect(field("Email").value).toBe("ann@example.com");
  });

  it("shows a password on request, and hides it again when the panel is left", async () => {
    const user = await openSignIn();
    await user.click(panel().getByRole("button", { name: "Show password" }));
    expect(field("Password").type).toBe("text");
    await user.click(byId("auth-modal-close"));
    await user.click(byId("nav-login-btn"));
    expect(field("Password").type).toBe("password");
    expect(panel().getByRole("button", { name: "Show password" })).toBeVisible();
  });
});
