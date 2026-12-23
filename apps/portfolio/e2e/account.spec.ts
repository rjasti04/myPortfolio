import type { User } from "@shared/types/auth.ts";
import { accessibilityProblems, API, expect, hydrated, type Page, pullDown, serve, test } from "./support";

const ANN: User = {
  id: "1",
  email: "ann@example.com",
  username: "ann",
  created_at: "2026-01-01T00:00:00Z",
  is_active: true,
  is_totp_enabled: false,
  email_verified_at: "2026-01-01T00:00:00Z",
  role: "user",
  permissions: [],
};
const PAIR = { requires_2fa: false, pre_auth_token: null, access_token: "access", refresh_token: "refresh" };

const accountButton = (page: Page) => page.getByRole("button", { name: "Account menu for ann" });
const dialog = (page: Page, name: string) => page.getByRole("dialog", { name });

async function openPage(page: Page, address = "/"): Promise<void> {
  await page.goto(address);
  await hydrated(page, "#nav-auth-container button");
  await hydrated(page, "#auth-modal");
  await hydrated(page, "#scroll-to-top");
}

/** Opens the page of somebody who signed in before. */
async function openSignedIn(page: Page, user: Partial<User> = {}): Promise<void> {
  await serve(page, `${API}/auth/me`, { ...ANN, ...user });
  await page.addInitScript(() => {
    localStorage.setItem("rj_access_token", "access");
    localStorage.setItem("rj_refresh_token", "refresh");
  });
  await openPage(page);
  await expect(accountButton(page)).toBeVisible();
}

test("signing in and out needs no mouse, and lasts over a reload", async ({ page, problems }) => {
  const signIns = await serve(page, `${API}/auth/login`, PAIR);
  const profile = await serve(page, `${API}/auth/me`, ANN);
  const signOuts = await serve(page, `${API}/auth/logout`);
  await openPage(page);
  await page.getByRole("button", { name: "Sign in", exact: true }).press("Enter");
  await expect(page.getByLabel("Email or username")).toBeFocused();
  await page.keyboard.type("ann");
  await page.keyboard.press("Tab");
  await page.keyboard.type("secret");
  await page.keyboard.press("Enter");
  await expect(accountButton(page)).toBeFocused();
  await expect(dialog(page, "Sign in")).toBeHidden();
  expect(signIns.map((request) => request.postDataJSON() as unknown)).toEqual([
    { identifier: "ann", password: "secret" },
  ]);

  await page.reload();
  await hydrated(page, "#scroll-to-top");
  await accountButton(page).press("Enter");
  await expect(page.getByRole("button", { name: "Change username" })).toBeFocused();
  expect(profile.at(-1)?.headers().authorization).toBe("Bearer access");
  await page.keyboard.press("End");
  await page.keyboard.press("ArrowUp");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("button", { name: "Sign in", exact: true })).toBeFocused();
  expect(signOuts).toHaveLength(1);
  // On the live page the rest of the header stays dimmed and dead.
  await page.locator("#theme-toggle").click();
  expect(problems).toEqual([]);
});

test("a mailed link signs in only after a question that starts on No", async ({ page, problems }) => {
  await serve(page, `${API}/auth/me`, ANN);
  const spent = await serve(page, `${API}/auth/magic-link/verify`, PAIR);
  const link = `/#magic_token=h.${Buffer.from('{"hint":"ann@example.com"}').toString("base64url")}.s`;
  const question = page.getByRole("alertdialog", { name: "Finish signing in?" });
  await openPage(page, link);
  await expect(question).toContainText("signs this browser in as ann@example.com");
  await expect(question.getByRole("button", { name: "Not now" })).toBeFocused();
  expect(page.url()).not.toContain("magic_token");
  await page.keyboard.press("Enter");
  await expect(question).toBeHidden();
  expect(spent).toEqual([]);

  await page.goto("about:blank");
  await openPage(page, link);
  await question.getByRole("button", { name: "Sign in" }).click();
  await expect(accountButton(page)).toBeVisible();
  expect(spent.map((request) => request.postDataJSON() as { token: string })[0]?.token).toMatch(/^h\..+\.s$/);
  expect(problems).toEqual([]);
});

test("recovery codes are saved as a file, and are not lost to a stray key", async ({ page, problems }) => {
  const codes = ["aaaaa-11111", "bbbbb-22222"];
  const qr = "data:image/gif;base64,R0lGODlhAQABAAAAACH5BAEKAAEALAAAAAABAAEAAAICTAEAOw==";
  await serve(page, `${API}/auth/2fa/setup`, { secret: "BASE32", qr_code: qr });
  await serve(page, `${API}/auth/2fa/enable`, { message: "ok", recovery_codes: codes });
  await openSignedIn(page);
  await accountButton(page).click();
  await page.getByRole("button", { name: "Set up 2FA" }).click();
  await expect(page.getByAltText("QR code for your authenticator app")).toBeVisible();
  await page.locator("#auth-tab-2fa-setup").getByLabel("Current password").fill("secret");
  await page.locator("#auth-tab-2fa-setup").getByLabel("6-digit code").fill("123456");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("heading", { name: "Save your recovery codes" })).toBeFocused();

  const download = page.waitForEvent("download");
  await page.getByRole("button", { name: "Download .txt" }).click();
  expect((await download).suggestedFilename()).toBe("rjasti-recovery-codes.txt");

  const question = page.getByRole("alertdialog", { name: "Close without saving your codes?" });
  const waysOut = [() => page.keyboard.press("Escape"), () => page.locator("#auth-modal-close").click()];
  for (const leave of waysOut) {
    await leave();
    await expect(question.getByRole("button", { name: "Keep them open" })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(question).toBeHidden();
    await expect(page.getByText("aaaaa-11111")).toBeVisible();
  }
  await page.keyboard.press("Escape");
  await question.getByRole("button", { name: "Close anyway" }).click();
  await expect(page.locator("#auth-modal")).toBeHidden();
  await expect(accountButton(page)).toBeFocused();
  expect(problems).toEqual([]);
});

test("every panel fits the screen and has no serious accessibility problem", async ({ page, problems }) => {
  // A colour caught halfway through a fade is not the one that stays.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await serve(page, `${API}/auth/sessions`, [
    { session_id: "a", device_type: "Mobile Safari", ip_address: "192.0.2.1", created_at: "2026-01-01T00:00:00Z" },
  ]);
  const check = async (name: string) => {
    await expect(dialog(page, name)).toBeVisible();
    const card = page.locator(".auth-modal-content");
    expect(await card.evaluate((element) => element.scrollWidth - element.clientWidth), name).toBe(0);
    expect(await accessibilityProblems(page, "#auth-modal"), name).toEqual([]);
  };
  await openPage(page);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await check("Sign in");
  await page.getByRole("tab", { name: "Create account" }).click();
  await check("Create an account");
  await page.getByRole("tab", { name: "Sign in" }).click();
  await page.getByRole("button", { name: "Forgot password?" }).click();
  await check("Reset your password");

  await openSignedIn(page);
  for (const [item, name] of [
    ["Change username", "Change username"],
    ["Change password", "Change password"],
    ["Signed-in devices", "Signed-in devices"],
    ["Delete account", "Delete account"],
  ] as const) {
    await accountButton(page).click();
    await page.locator("#nav-user-dropdown").getByRole("button", { name: item }).click();
    await check(name);
    await page.keyboard.press("Escape");
  }
  expect(problems).toEqual([]);
});

test("a swipe down closes the dialog", async ({ page, isMobile }) => {
  test.skip(!isMobile, "it needs a touch screen");
  await openPage(page);
  await page.getByRole("button", { name: "Sign in", exact: true }).tap();
  const top = (await page.locator(".auth-modal-content").boundingBox())?.y ?? 0;
  const short = await pullDown(page, top + 20, 60);
  await short();
  await expect(page.locator(".auth-modal-content")).toHaveCSS("transform", "none");
  await expect(dialog(page, "Sign in")).toBeVisible();
  const long = await pullDown(page, top + 20, 100);
  await long();
  await expect(dialog(page, "Sign in")).toBeHidden();
});
