import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { resetApiBase } from "../api-client/base.ts";
import { ApiError } from "../api-client/errors.ts";
import * as account from "../auth/account.ts";
import { answer, installBrowser, installFetch } from "./browser.ts";

const API = "https://rjasti.com/api";
const PAIR = { requires_2fa: false, access_token: "access-1", refresh_token: "refresh-1" };
const stored = () => [localStorage.getItem("rj_access_token"), localStorage.getItem("rj_refresh_token")];

let browser: ReturnType<typeof installBrowser>;

beforeEach(() => {
  browser = installBrowser();
  resetApiBase();
});

test("login sends the email only for an email, and stores the pair", async () => {
  const sent = installFetch(() => answer(200, PAIR));

  await account.loginUser(" rj@example.com ", "secret");
  await account.loginUser("rj", "secret");

  assert.deepEqual(sent[0]?.body, { identifier: "rj@example.com", password: "secret", email: "rj@example.com" });
  assert.deepEqual(sent[1]?.body, { identifier: "rj", password: "secret" });
  assert.deepEqual(stored(), ["access-1", "refresh-1"]);
});

test("a login that needs a code stores nothing", async () => {
  installFetch(() => answer(200, { requires_2fa: true, pre_auth_token: "pre", access_token: null }));

  const result = await account.loginUser("rj", "secret");

  assert.equal(result.pre_auth_token, "pre");
  assert.deepEqual(stored(), [null, null]);
});

test("a wrong password is one request and keeps an existing session", async () => {
  localStorage.setItem("rj_access_token", "old");
  localStorage.setItem("rj_refresh_token", "old-refresh");
  const sent = installFetch(() => answer(401, { detail: "Incorrect username or password" }));

  await assert.rejects(account.loginUser("rj", "nope"), /Incorrect username or password/);

  assert.equal(sent.length, 1);
  assert.deepEqual(stored(), ["old", "old-refresh"]);
});

test("only a 403 on login asks for email confirmation", async () => {
  const failure = async (status: number) => {
    installFetch(() => answer(status, { detail: "No" }));
    return account.loginUser("rj", "secret").catch((error: unknown) => error as ApiError);
  };

  assert.equal(((await failure(403)) as ApiError).needsEmailVerification, true);
  assert.equal(((await failure(401)) as ApiError).needsEmailVerification, false);
});

test("a code and a sign-in link each end in a stored pair", async () => {
  const sent = installFetch(() => answer(200, PAIR));

  await account.verify2FA("pre", "123456");
  assert.deepEqual(sent[0]?.body, { pre_auth_token: "pre", code: "123456" });
  assert.deepEqual(stored(), ["access-1", "refresh-1"]);

  installFetch(() => answer(200, { requires_2fa: true, pre_auth_token: "pre", access_token: "x", refresh_token: "y" }));
  await account.verifyMagicLink("link");
  assert.deepEqual(stored(), ["access-1", "refresh-1"], "a link that still needs a code stores nothing");
});

test("registering does not sign in", async () => {
  const sent = installFetch(() => answer(202, { message: "Check your inbox" }));

  const result = await account.registerUser(" rj@example.com ", "long-enough", " RJ_04 ");

  assert.equal(result.message, "Check your inbox");
  assert.deepEqual(sent[0]?.body, { email: "rj@example.com", password: "long-enough", username: "rj_04" });
  assert.equal(sent.length, 1);
  assert.deepEqual(stored(), [null, null]);
});

test("a username check reports a failure instead of throwing", async (t) => {
  t.mock.method(console, "error", () => {});
  const sent = installFetch(() => answer(429, { detail: "Slow down" }));
  assert.deepEqual(await account.checkUsernameAvailable("A b"), { available: false, reason: "Slow down" });
  assert.equal(sent[0]?.url, `${API}/auth/username-available?u=a%20b`);

  installFetch(() => {
    throw new TypeError("Failed to fetch");
  });
  assert.equal((await account.checkUsernameAvailable("rj")).available, false);
});

test("a wrong re-authentication password is one request, not a refresh", async () => {
  localStorage.setItem("rj_access_token", "access");
  localStorage.setItem("rj_refresh_token", "refresh-0");
  const sent = installFetch(() => answer(400, { detail: "Incorrect current password" }));

  await assert.rejects(account.enable2FA("nope", "123456"), /Incorrect current password/);

  assert.deepEqual(
    sent.map((request) => request.url),
    [`${API}/auth/2fa/enable`],
  );
  assert.deepEqual(stored(), ["access", "refresh-0"]);
});

test("logout sends the refresh token and no bearer", async () => {
  localStorage.setItem("rj_access_token", "expired");
  localStorage.setItem("rj_refresh_token", "refresh-0");
  const sent = installFetch(() => answer(200));

  await account.logoutUser();

  assert.equal(sent[0]?.url, `${API}/auth/logout`);
  assert.deepEqual(sent[0]?.body, { refresh_token: "refresh-0" });
  assert.equal(sent[0]?.headers.Authorization, undefined);
  assert.deepEqual(stored(), [null, null]);
  assert.equal(browser.authChanges(), 1);
});

test("logout falls back to the bearer, and sends nothing with no token", async () => {
  localStorage.setItem("rj_access_token", "access");
  const sent = installFetch(() => answer(200));

  await account.logoutUser();
  await account.logoutUser();

  assert.equal(sent.length, 1);
  assert.equal(sent[0]?.headers.Authorization, "Bearer access");
});

test("logout does not wait for the server to sign this device out", async () => {
  localStorage.setItem("rj_access_token", "access");
  localStorage.setItem("rj_refresh_token", "refresh-0");
  let give = (_: Response) => {};
  const sent = installFetch(() => new Promise((resolve) => (give = resolve)));

  const ended = account.logoutUser();

  assert.deepEqual(stored(), [null, null]);
  assert.equal(browser.authChanges(), 1);
  assert.deepEqual(sent[0]?.body, { refresh_token: "refresh-0" });
  assert.equal(sent[0]?.keepalive, true, "closing the page must not cancel the request");
  give(answer(200));
  await ended;
  assert.equal(browser.authChanges(), 1);
});

test("logout offline still signs this device out", async () => {
  localStorage.setItem("rj_refresh_token", "refresh-0");
  installFetch(() => {
    throw new TypeError("Failed to fetch");
  });

  await account.logoutUser();

  assert.deepEqual(stored(), [null, null]);
  assert.equal(browser.authChanges(), 1);
});

test("a session id is percent-encoded into the path", async () => {
  const sent = installFetch(() => answer(200, { message: "ok" }));

  await account.revokeSession("../account?x=1");

  assert.equal(sent[0]?.url, `${API}/auth/sessions/..%2Faccount%3Fx%3D1`);
});

test("isTwoFactorCode takes a TOTP or a recovery code", () => {
  for (const code of ["123456", " 123456 ", "abcde-fgh1j", "ABCDE FGHOI"]) {
    assert.equal(account.isTwoFactorCode(code), true, code);
  }
  for (const code of ["", "12345", "1234567", "abcde-fghu1", "a-b-c-d-e-f-g-h-1-j"]) {
    assert.equal(account.isTwoFactorCode(code), false, code);
  }
});
