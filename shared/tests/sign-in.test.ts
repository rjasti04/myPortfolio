import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";
import { resetApiBase } from "../api-client/base.ts";
import { confirmSignIn, FORGOT_PASSWORD_HREF, signIn } from "../auth/sign-in.ts";
import { answer, installBrowser, installFetch } from "./browser.ts";

const read = (path: string) => readFileSync(new URL(`../../${path}`, import.meta.url), "utf8");
const PAIR = { requires_2fa: false, access_token: "access-1", refresh_token: "refresh-1" };
const stored = () => [localStorage.getItem("rj_access_token"), localStorage.getItem("rj_refresh_token")];

let browser: ReturnType<typeof installBrowser>;

beforeEach(() => {
  browser = installBrowser();
  resetApiBase();
});

test("a password that is enough stores the pair, and tells the page once", async () => {
  installFetch(() => answer(200, PAIR));
  assert.deepEqual(await signIn("rj", "secret"), { is: "in" });
  assert.deepEqual(stored(), ["access-1", "refresh-1"]);
  assert.equal(browser.authChanges(), 1);
});

test("an account with a second factor is asked for a code, and is not in before it", async () => {
  installFetch(() => answer(200, { requires_2fa: true, pre_auth_token: "pre", access_token: null }));
  assert.deepEqual(await signIn("rj", "secret"), { is: "code", token: "pre" });
  assert.deepEqual(stored(), [null, null]);
  assert.equal(browser.authChanges(), 0);
});

test("an answer that is no whole session is not called one", async () => {
  for (const part of [
    { ...PAIR, refresh_token: null },
    { ...PAIR, access_token: null },
    { ...PAIR, requires_2fa: true },
  ]) {
    installFetch(() => answer(200, part));
    assert.deepEqual(await signIn("rj", "secret"), {
      is: "refused",
      message: "Couldn't sign you in. Try again.",
      isOver: true,
    });
  }
  assert.deepEqual(stored(), [null, null]);
  assert.equal(browser.authChanges(), 0);
});

test("a code, or a recovery code as people type it, ends in a session", async () => {
  const sent = installFetch(() => answer(200, PAIR));
  assert.deepEqual(await confirmSignIn("pre", " 123456 "), { is: "in" });
  assert.deepEqual(await confirmSignIn("pre", "abcde-fgh0k"), { is: "in" });
  assert.deepEqual(
    sent.map(({ url, body }) => [url, body]),
    [
      ["https://rjasti.com/api/auth/2fa/verify", { pre_auth_token: "pre", code: "123456" }],
      ["https://rjasti.com/api/auth/2fa/verify", { pre_auth_token: "pre", code: "abcde-fgh0k" }],
    ],
  );
  assert.equal(browser.authChanges(), 2);
});

test("what cannot be right is refused here, without a request", async () => {
  const sent = installFetch(() => answer(200, PAIR));
  for (const [name, password] of [
    ["", "secret"],
    ["  ", "secret"],
    ["rj", ""],
  ] as const) {
    const result = await signIn(name, password);
    assert.deepEqual(result, {
      is: "refused",
      message: "Enter your email or username and password.",
      isOver: false,
    });
  }
  for (const code of ["", "12345", "1234567", "not a code"]) {
    const result = await confirmSignIn("pre", code);
    assert.equal(result.is === "refused" && !result.isOver, true, code);
  }
  assert.equal(sent.length, 0);
});

test("a refused password says why, and changes nothing", async () => {
  installFetch(() => answer(401, { detail: "Incorrect username or password" }));
  assert.deepEqual(await signIn("rj", "nope"), {
    is: "refused",
    message: "Incorrect username or password",
    isOver: false,
  });
  assert.deepEqual(stored(), [null, null]);
  assert.equal(browser.authChanges(), 0);
});

test("a refused code has spent its token", async () => {
  const after = async (detail: string) => {
    installFetch(() => answer(400, { detail }));
    const result = await confirmSignIn("pre", "123456");
    assert.equal(result.is === "refused" && result.isOver, true);
    return result.is === "refused" ? result.message : "";
  };
  assert.equal(await after("Invalid 2FA code"), "Invalid 2FA code. Enter your password again.");
  // The server's own advice stands alone.
  const expired = "This sign-in attempt has expired. Please log in again.";
  assert.equal(await after(expired), expired);
  const locked = "Two-factor verification is temporarily locked. Try again in 15 minutes.";
  assert.equal(await after(locked), locked);
});

test("a code that was never judged can be sent again with the same token", async () => {
  for (const status of [429, 500, 503]) {
    installFetch(() => answer(status, { detail: "Not now" }));
    assert.deepEqual(await confirmSignIn("pre", "123456"), { is: "refused", message: "Not now", isOver: false });
  }
  installFetch(() => Promise.reject(new TypeError("Failed to fetch")));
  const result = await confirmSignIn("pre", "123456");
  assert.equal(result.is === "refused" && !result.isOver, true);
  assert.match(result.is === "refused" ? result.message : "", /Couldn't reach the server/);
});

test("the way to a new password is one address, on every page and on the main site", () => {
  const [path, fragment] = FORGOT_PASSWORD_HREF.split("#");
  assert.equal(path, "/");
  assert.ok(read("frontend/js/auth-loader.js").includes(`"#${fragment}"`), "the main site answers it");
  // Quant has its own sign-in code (ADR-038), so its link is held here.
  assert.ok(read("apps/quant/src/pages/LoginScreenView.tsx").includes(`href="${FORGOT_PASSWORD_HREF}"`));
});
