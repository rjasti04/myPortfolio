import { ACCESS_TOKEN_KEY, announceAuthChange } from "@shared/auth/tokens.ts";
import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { accountView, showPanel } from "@/features/account/view";
import {
  alertText,
  ANN,
  answers,
  byId,
  dialogName,
  late,
  menuItem,
  openFromMenu,
  refuse,
  sentTo,
  STRONG,
  submit,
  toasts,
  userButton,
} from "./page";

describe("changing the account", () => {
  it("changes the password, then closes", async () => {
    answers["POST /auth/change-password"] = { message: "ok" };
    const user = await openFromMenu("Change password");
    expect(byId("change-pw-strength-text")).toHaveTextContent("Strength: Weak");
    await submit(user, { "Current password": "old", "New password": "weak", "Confirm new password": "weak" });
    expect(alertText()).toBe(
      "Your new password needs at least 8 characters, an uppercase letter, a number and a symbol.",
    );
    expect(byId("change-req-upper")).toHaveClass("invalid");
    await submit(user, { "New password": STRONG, "Confirm new password": STRONG });
    expect(await screen.findByText("Password changed.")).toBeVisible();
    expect(sentTo("POST /auth/change-password")).toEqual([{ current_password: "old", new_password: STRONG }]);
    await waitFor(() => expect(dialogName()).toBeNull(), { timeout: 2500 });
    expect(await userButton()).toHaveFocus();
  });

  it("does not close another panel that was opened in the meantime", async () => {
    answers["POST /auth/change-password"] = { message: "ok" };
    const user = await openFromMenu("Change password");
    await submit(user, { "Current password": "old", "New password": STRONG, "Confirm new password": STRONG });
    await screen.findByText("Password changed.");
    await user.keyboard("{Escape}");
    await user.click(await userButton());
    await user.click(menuItem("Change username"));
    await act(() => new Promise((resolve) => setTimeout(resolve, 1600)));
    expect(dialogName()).toBe("Change username");
  });

  it("changes the username, and the menu shows it", async () => {
    const user = await openFromMenu("Change username");
    answers["PATCH /auth/username"] = { ...ANN, username: "anna" };
    answers["GET /auth/me"] = { ...ANN, username: "anna" };
    await submit(user, { "New username": "Anna" });
    expect(await screen.findByRole("button", { name: "Account menu for anna" })).toBeVisible();
    expect(sentTo("PATCH /auth/username")).toEqual([{ username: "anna" }]);
    expect(toasts()).toEqual(["Username updated."]);
    expect(dialogName()).toBeNull();
  });

  it("leaves the panel that is open alone when an answer comes late", async () => {
    const reply = late({ username: "anna" });
    answers["PATCH /auth/username"] = reply.answer;
    const user = await openFromMenu("Change username");
    await submit(user, { "New username": "Anna" });
    await user.keyboard("{Escape}");
    await user.click(await userButton());
    await user.click(menuItem("Change password"));
    await reply.arrive();
    expect(toasts()).toEqual(["Username updated."]);
    expect(dialogName()).toBe("Change password");
  });

  it("deletes the account only with the password and the typed word, then signs out", async () => {
    answers["POST /auth/delete-account"] = { message: "Account deactivated." };
    const user = await openFromMenu("Delete account");
    await submit(user, { "Current password": "secret", "Type DELETE to confirm": "delet" });
    expect(alertText()).toBe("Type DELETE to confirm.");
    expect(sentTo("POST /auth/delete-account")).toEqual([]);
    await submit(user, { "Type DELETE to confirm": "delete" });
    expect(await screen.findByText("Account deactivated.")).toBeVisible();
    expect(sentTo("POST /auth/delete-account")).toEqual([
      { current_password: "secret", confirmation_phrase: "delete" },
    ]);
    await waitFor(() => expect(byId("nav-login-btn")).toHaveFocus(), { timeout: 3000 });
    expect(dialogName()).toBeNull();
    expect(localStorage.getItem(ACCESS_TOKEN_KEY)).toBeNull();
  });
});

describe("two-factor authentication", () => {
  const CODES = ["aaaaa-11111", "bbbbb-22222"];
  const shownCodes = () => [...byId("2fa-codes-list").querySelectorAll("code")].map((code) => code.textContent);

  async function turnOn() {
    answers["POST /auth/2fa/setup"] = { secret: "BASE32", qr_code: "data:image/png;base64,AA==" };
    answers["POST /auth/2fa/enable"] = { message: "ok", recovery_codes: CODES };
    const user = await openFromMenu("Set up 2FA");
    await waitFor(() => expect(byId("2fa-setup-container")).toBeVisible());
    expect(byId("2fa-qr-img")).toHaveAttribute("src", "data:image/png;base64,AA==");
    expect(byId("2fa-secret-text")).toHaveTextContent("BASE32");
    await submit(user, { "Current password": "secret", "6-digit code": "123456" });
    await waitFor(() => expect(byId("2fa-codes-title")).toHaveFocus());
    return user;
  }

  it("is turned on, and shows the recovery codes in place of the secret", async () => {
    const user = await turnOn();
    expect(sentTo("POST /auth/2fa/enable")).toEqual([{ current_password: "secret", code: "123456" }]);
    expect(shownCodes()).toEqual(CODES);
    expect(byId("2fa-secret-text")).toBeEmptyDOMElement();
    expect(byId("2fa-qr-img")).not.toHaveAttribute("src");
    expect(byId("2fa-enable-form")).not.toBeVisible();

    vi.stubGlobal("isSecureContext", true);
    await user.click(byId("2fa-codes-copy"));
    expect(await navigator.clipboard.readText()).toBe(
      `rjasti.com recovery codes. Each works once.\n\n${CODES.join("\n")}\n`,
    );
    expect(byId("2fa-codes-status")).toHaveTextContent("Copied.");

    await user.click(screen.getByRole("button", { name: "I've saved these" }));
    expect(dialogName()).toBeNull();
    expect(shownCodes()).toEqual([]);
    expect(byId("2fa-codes-status")).toBeEmptyDOMElement();
  });

  it("saves the codes as a file", async () => {
    const user = await turnOn();
    const files: Blob[] = [];
    vi.stubGlobal(
      "URL",
      Object.assign(URL, {
        createObjectURL: (file: Blob) => (files.push(file), "blob:codes"),
        revokeObjectURL: vi.fn(),
      }),
    );
    const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
      expect([this.href, this.download]).toEqual(["blob:codes", "rjasti-recovery-codes.txt"]);
    });
    await user.click(screen.getByRole("button", { name: "Download .txt" }));
    expect(click).toHaveBeenCalledOnce();
    const reader = new FileReader();
    reader.readAsText(files[0] as Blob);
    await waitFor(() => expect(reader.result).toContain(CODES.join("\n")));
  });

  it("asks before the codes are lost to a stray key, and ignores a click beside the dialog", async () => {
    const user = await turnOn();
    fireEvent.pointerDown(byId("auth-modal"));
    fireEvent.click(byId("auth-modal"));
    expect(screen.queryByRole("alertdialog")).toBeNull();
    await user.keyboard("{Escape}");
    const question = screen.getByRole("alertdialog", { name: "Close without saving your codes?" });
    await user.click(within(question).getByRole("button", { name: "Keep them open" }));
    expect(shownCodes()).toEqual(CODES);
    expect(byId("2fa-codes-title")).toHaveFocus();
    await user.keyboard("{Escape}");
    await user.click(screen.getByRole("button", { name: "Close anyway" }));
    await waitFor(() => expect(dialogName()).toBeNull());
    expect(accountView().state).toEqual({});
  });

  describe("answered after the visitor has left", () => {
    const TOKEN = `h.${btoa(JSON.stringify({ sub: "1" }))}.s`;

    async function askForCodesAndLeave() {
      const reply = late({ message: "ok", recovery_codes: CODES });
      answers["POST /auth/2fa/setup"] = { secret: "BASE32", qr_code: "data:image/png;base64,AA==" };
      answers["POST /auth/2fa/enable"] = reply.answer;
      const user = await openFromMenu("Set up 2FA");
      localStorage.setItem(ACCESS_TOKEN_KEY, TOKEN);
      await submit(user, { "Current password": "secret", "6-digit code": "123456" });
      await user.keyboard("{Escape}");
      expect(dialogName()).toBeNull();
      return { user, reply };
    }

    it("shows the recovery codes all the same", async () => {
      const { reply } = await askForCodesAndLeave();
      await reply.arrive();
      expect(dialogName()).toBe("Set up two-factor authentication");
      expect(shownCodes()).toEqual(CODES);
      expect(byId("2fa-codes-title")).toHaveFocus();
    });

    it("puts them in place of another panel, with the focus on them", async () => {
      const reply = late({ recovery_codes: CODES });
      answers["POST /auth/2fa/recovery-codes"] = reply.answer;
      const user = await openFromMenu("Manage 2FA", { is_totp_enabled: true });
      localStorage.setItem(ACCESS_TOKEN_KEY, TOKEN);
      await user.click(byId("2fa-regen-toggle"));
      await user.type(byId("2fa-regen-password"), "secret");
      await user.type(byId("2fa-regen-code"), "123456{Enter}");
      act(() => void showPanel("username"));
      await reply.arrive();
      expect(dialogName()).toBe("Two-factor authentication");
      expect(byId("2fa-codes-title")).toHaveFocus();
    });

    it("shows them to nobody else", async () => {
      const { user, reply } = await askForCodesAndLeave();
      await user.click(await userButton());
      await user.click(menuItem("Sign out"));
      await waitFor(() => expect(localStorage.getItem(ACCESS_TOKEN_KEY)).toBeNull());
      await reply.arrive();
      expect(dialogName()).toBeNull();
      expect(shownCodes()).toEqual([]);
    });

    it("keeps the secret to itself", async () => {
      const reply = late({ secret: "BASE32", qr_code: "data:image/png;base64,AA==" });
      answers["POST /auth/2fa/setup"] = reply.answer;
      const user = await openFromMenu("Set up 2FA");
      await user.keyboard("{Escape}");
      await reply.arrive();
      expect(byId("2fa-secret-text")).toBeEmptyDOMElement();
    });
  });

  it("keeps the codes on screen when the session ends", async () => {
    await turnOn();
    answers["GET /auth/me"] = refuse(401, "expired");
    answers["POST /auth/refresh"] = refuse(401, "revoked");
    await act(async () => announceAuthChange());
    await waitFor(() => expect(localStorage.getItem(ACCESS_TOKEN_KEY)).toBeNull());
    expect(shownCodes()).toEqual(CODES);
  });

  it("says when it cannot be set up", async () => {
    answers["POST /auth/2fa/setup"] = refuse(400, "2FA is already on.");
    await openFromMenu("Set up 2FA");
    await waitFor(() => expect(alertText()).toBe("2FA is already on."));
    expect(byId("2fa-setup-container")).not.toBeVisible();
  });

  it("is turned off with the password and a code", async () => {
    answers["POST /auth/2fa/disable"] = { message: "ok" };
    const user = await openFromMenu("Manage 2FA", { is_totp_enabled: true });
    const fields = { "6-digit code or recovery code": "12", "Current password": "secret" };
    // The other form on this panel has a field of the same name, which is hidden.
    await user.type(byId("2fa-disable-password"), "secret");
    await user.type(byId("2fa-disable-code"), fields["6-digit code or recovery code"]);
    await user.click(byId("2fa-disable-submit-btn"));
    expect(byId("2fa-disable-error")).toHaveTextContent("Enter the 6-digit code");
    expect(byId("2fa-regen-error")).toBeEmptyDOMElement();
    await user.type(byId("2fa-disable-code"), "3456");
    await user.click(byId("2fa-disable-submit-btn"));
    await waitFor(() => expect(dialogName()).toBeNull());
    expect(sentTo("POST /auth/2fa/disable")).toEqual([{ current_password: "secret", code: "123456" }]);
    expect(toasts()).toEqual(["Two-factor authentication is off."]);
  });

  it("makes new recovery codes, and shows them once", async () => {
    answers["POST /auth/2fa/recovery-codes"] = { recovery_codes: CODES };
    const user = await openFromMenu("Manage 2FA", { is_totp_enabled: true });
    const toggle = byId("2fa-regen-toggle");
    await user.click(toggle);
    expect(toggle).toHaveAttribute("aria-expanded", "true");
    expect(byId("2fa-regen-password")).toHaveFocus();
    await user.keyboard("secret");
    await user.type(byId("2fa-regen-code"), "123456{Enter}");
    await waitFor(() => expect(byId("2fa-codes-title")).toHaveFocus());
    expect(shownCodes()).toEqual(CODES);
    expect(document.querySelectorAll("[id='2fa-codes']")).toHaveLength(1);
    expect(sentTo("POST /auth/2fa/recovery-codes")).toEqual([{ current_password: "secret", code: "123456" }]);
    await user.click(screen.getByRole("button", { name: "I've saved these" }));
    expect(toggle).toHaveFocus();
    expect(toggle).toHaveAttribute("aria-expanded", "false");
    expect(shownCodes()).toEqual([]);
  });
});

describe("the signed-in devices", () => {
  const device = (id: string, type: string | null) => ({ session_id: id, device_type: type, ip_address: "192.0.2.1" });
  const names = () => [...document.querySelectorAll(".auth-session-device")].map((name) => name.textContent?.trim());

  it("lists them, and signs one out after asking", async () => {
    answers["GET /auth/sessions"] = [device("a", "Mobile Safari"), device("b", null)];
    answers["DELETE /auth/sessions/a"] = { message: "ok" };
    const user = await openFromMenu("Signed-in devices");
    await waitFor(() => expect(names()).toEqual(["Mobile Safari", "Desktop Device"]));
    await user.click(screen.getByRole("button", { name: "Sign out Mobile Safari" }));
    const question = screen.getByRole("alertdialog", { name: "Sign out this device?" });
    await user.click(within(question).getByRole("button", { name: "Cancel" }));
    expect(sentTo("DELETE /auth/sessions/a")).toEqual([]);

    answers["GET /auth/sessions"] = [device("b", null)];
    await user.click(screen.getByRole("button", { name: "Sign out Mobile Safari" }));
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(names()).toEqual(["Desktop Device"]));
    expect(toasts()).toEqual(["Device signed out."]);
  });

  it("signs out all the others after asking", async () => {
    answers["GET /auth/sessions"] = [device("a", "Mobile Safari")];
    answers["POST /auth/sessions/revoke-others"] = { message: "ok" };
    const user = await openFromMenu("Signed-in devices");
    await waitFor(() => expect(names()).toHaveLength(1));
    answers["GET /auth/sessions"] = [];
    await user.click(byId("revoke-others-btn"));
    await user.click(screen.getByRole("button", { name: "Log them out" }));
    expect(await screen.findByText("No other devices are signed in.")).toBeVisible();
    expect(sentTo("POST /auth/sessions/revoke-others")).toHaveLength(1);
  });

  it("says when they cannot be loaded, or one cannot be signed out", async () => {
    answers["GET /auth/sessions"] = refuse(500, "Something broke.");
    await openFromMenu("Signed-in devices");
    expect(await screen.findByText("Couldn't load your devices.")).toBeVisible();
    expect(alertText()).toBe("Something broke.");
  });

  it("gives the button back when a device could not be signed out", async () => {
    answers["GET /auth/sessions"] = [device("a", "Mobile Safari")];
    answers["DELETE /auth/sessions/a"] = refuse(500, "Something broke.");
    const user = await openFromMenu("Signed-in devices");
    await user.click(await screen.findByRole("button", { name: "Sign out Mobile Safari" }));
    await user.click(within(screen.getByRole("alertdialog")).getByRole("button", { name: "Sign out" }));
    await waitFor(() => expect(alertText()).toBe("Something broke."));
    expect(screen.getByRole("button", { name: "Sign out Mobile Safari" })).toBeEnabled();
  });
});
