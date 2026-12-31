import { describe, expect, it, vi } from "vitest";
import { adminRoutes } from "../answers";
import { tokenFor, user } from "../stand-in";
import { address, heading, later, open, screen, settle, status, waitFor } from "./page";

const LOG_IN = "POST /auth/login";
const CHECK = "POST /auth/2fa/verify";
const PASSWORD = "not a real password";
const pair = { requires_2fa: false, access_token: tokenFor(user().id), refresh_token: "refresh" };
const asksForCode = { requires_2fa: true, pre_auth_token: "pre-1", access_token: null };

const nameBox = () => screen.getByLabelText<HTMLInputElement>("Email or username");
const passwordBox = () => screen.getByLabelText<HTMLInputElement>("Password");
const codeBox = () => screen.getByLabelText<HTMLInputElement>("Authenticator or recovery code");
const button = (name: string) => screen.getByRole("button", { name });
const stored = () => localStorage.getItem("rj_access_token");

/** Opens Admin as nobody. `logIn` fills in the sign-in and sends it. */
async function closed(answers: Parameters<typeof open>[1], at = "/") {
  const page = await open(at, { ...adminRoutes(), ...answers }, { isLoggedIn: false });
  await heading("Sign in to Admin");
  const logIn = async (name = "sam") => {
    await page.user.type(nameBox(), name);
    await page.user.type(passwordBox(), PASSWORD);
    await page.user.click(button("Sign in"));
  };
  const toTheCode = async () => {
    await logIn();
    await heading("Enter your code");
  };
  return { ...page, logIn, toTheCode };
}

describe("the sign-in", () => {
  it("lets somebody in at the address they came for", async () => {
    const { logIn, to } = await closed({ [LOG_IN]: pair }, "/visitors");
    await logIn();
    expect(await heading("Visitors")).toBeVisible();
    expect(address()).toBe("/admin/visitors");
    expect(to(LOG_IN).map(({ json }) => json)).toEqual([{ identifier: "sam", password: PASSWORD }]);
    expect(to("GET /auth/me")).toHaveLength(1);
  });

  it("keeps the door up while the account is checked, and says when it has no access", async () => {
    const me = later<unknown>();
    const { logIn } = await closed({ [LOG_IN]: pair, "GET /auth/me": () => me.answer });
    await logIn();
    expect(await screen.findByText("Checking access…")).toBeVisible();
    expect(screen.getByText("What happened on rjasti.com.")).toBeVisible();
    me.give(user({ role: "user" }));
    expect(await heading("No access")).toBeVisible();
    expect(button("Logout")).toBeVisible();
  });

  it("shows no door to somebody whose session is only being checked", async () => {
    await open("/", { "GET /auth/me": () => later<unknown>().answer });
    expect(await screen.findByText("Checking access…")).toBeVisible();
    expect(screen.queryByText("What happened on rjasti.com.")).toBeNull();
  });

  it("leads to the main site for a new password", async () => {
    await closed({});
    expect(screen.getByRole("link", { name: "Forgot your password?" })).toHaveAttribute("href", "/#forgot-password");
  });

  it("asks for what is missing without a request", async () => {
    const { user: person, sent } = await closed({});
    await person.click(button("Sign in"));
    expect(screen.getByRole("alert")).toHaveTextContent("Enter your email or username and password.");
    await person.type(nameBox(), "sam{Enter}");
    expect(screen.getByRole("alert")).toBeVisible();
    expect(passwordBox()).toHaveFocus();
    expect(sent).toEqual([]);
  });

  it("says why it was refused, keeps the name and empties the password", async () => {
    const { logIn } = await closed({ [LOG_IN]: status(401, "Incorrect username or password") });
    await logIn();
    expect(await screen.findByRole("alert")).toHaveTextContent("Incorrect username or password");
    expect(nameBox()).toHaveValue("sam");
    expect(passwordBox()).toHaveValue("");
    expect(passwordBox()).toHaveFocus();
    expect(stored()).toBeNull();
  });

  it("does not call a lost connection a wrong password", async () => {
    const { logIn } = await closed({
      [LOG_IN]: () => {
        throw new TypeError("Failed to fetch");
      },
    });
    await logIn();
    expect(await screen.findByRole("alert")).toHaveTextContent(/Couldn't reach the server/);
  });

  it("sends once, however often it is pressed", async () => {
    const answer = later<unknown>();
    const { logIn, user: person, to } = await closed({ [LOG_IN]: () => answer.answer });
    await logIn();
    expect(button("Sign in")).toHaveAttribute("aria-busy", "true");
    await person.click(button("Sign in"));
    await person.type(passwordBox(), "{Enter}");
    expect(to(LOG_IN)).toHaveLength(1);
    answer.give(pair);
    expect(await heading("Overview")).toBeVisible();
  });
});

describe("the code", () => {
  it("lets somebody in, and is not asked for before the password", async () => {
    const { toTheCode, user: person, to } = await closed({ [LOG_IN]: asksForCode, [CHECK]: pair });
    await toTheCode();
    expect(stored()).toBeNull();
    expect(codeBox()).toHaveFocus();
    expect(screen.queryByRole("link", { name: "Forgot your password?" })).toBeNull();
    await person.keyboard("123456{Enter}");
    expect(await heading("Overview")).toBeVisible();
    expect(to(CHECK).map(({ json }) => json)).toEqual([{ pre_auth_token: "pre-1", code: "123456" }]);
  });

  it("refuses what cannot be one without a request, and stays", async () => {
    const { toTheCode, user: person, to } = await closed({ [LOG_IN]: asksForCode });
    await toTheCode();
    await person.keyboard("12345{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent(/6-digit authenticator code/);
    expect(codeBox()).toHaveFocus();
    expect(to(CHECK)).toEqual([]);
  });

  it("starts at the password again once it was refused: its token is spent", async () => {
    const { toTheCode, user: person } = await closed({
      [LOG_IN]: asksForCode,
      [CHECK]: status(400, "Invalid 2FA code"),
    });
    await toTheCode();
    await person.keyboard("123456{Enter}");
    expect(await heading("Sign in to Admin")).toBeVisible();
    expect(screen.getByRole("alert")).toHaveTextContent("Invalid 2FA code. Enter your password again.");
    expect(nameBox()).toHaveValue("sam");
    expect(passwordBox()).toHaveValue("");
    expect(passwordBox()).toHaveFocus();
  });

  it("can be sent again when nobody answered", async () => {
    let isDown = true;
    const {
      toTheCode,
      user: person,
      to,
    } = await closed({
      [LOG_IN]: asksForCode,
      [CHECK]: () => {
        if (isDown) throw new TypeError("Failed to fetch");
        return pair;
      },
    });
    await toTheCode();
    await person.keyboard("123456{Enter}");
    expect(await screen.findByRole("alert")).toHaveTextContent(/Couldn't reach the server/);
    expect(codeBox()).toHaveValue("123456");
    isDown = false;
    await person.click(button("Check the code"));
    expect(await heading("Overview")).toBeVisible();
    expect(to(CHECK)).toHaveLength(2);
  });

  it("has a way back, which forgets it", async () => {
    const { toTheCode, user: person } = await closed({ [LOG_IN]: asksForCode });
    await toTheCode();
    await person.click(button("Back"));
    expect(await heading("Sign in to Admin")).toBeVisible();
    expect(nameBox()).toHaveValue("sam");
    expect(passwordBox()).toHaveValue("");
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

it("writes neither the password nor the code anywhere", async () => {
  const written: string[] = [];
  const setItem = Storage.prototype.setItem;
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (this: Storage, key, value) {
    written.push(`${key}=${value}`);
    setItem.call(this, key, value);
  });
  const { toTheCode, user: person } = await closed({ [LOG_IN]: asksForCode, [CHECK]: pair });
  await toTheCode();
  // Nor to the page: the step that took the password is gone, and its box with it.
  expect(document.body.innerHTML).not.toContain(PASSWORD);
  await person.keyboard("123456{Enter}");
  await heading("Overview");
  await settle();
  await waitFor(() => expect(written.map((entry) => entry.split("=")[0])).toContain("rj_refresh_token"));
  expect(written.join()).not.toMatch(new RegExp(`${PASSWORD}|123456|pre-1`));
  expect(window.location.href + JSON.stringify(window.history.state)).not.toMatch(
    new RegExp(`${PASSWORD}|123456|pre-1|sam`),
  );
});
