import { changePassword, resetPassword } from "@shared/auth/account.ts";
import { CurrentPasswordField, NewPasswordFields, newPasswordProblem } from "./fields";
import { FormError, FormSuccess, SubmitButton, usePanelForm } from "./form";
import { Panel } from "./Panel";
import { isOnShow, leavePanel, showPanel, updatePanel, usePanelState } from "./view";

/** Long enough to read what was done. */
const SIGN_IN_AFTER_MS = 2000;
const CLOSE_AFTER_MS = 1500;

/** Reached from the link in the mail about a forgotten password. */
export function ResetPasswordPanel() {
  const { token = "" } = usePanelState("reset-password");
  const { formProps, values, isBusy, isReady } = usePanelForm({
    failure: "Your password wasn't changed. Try again, or request a new reset link.",
    check: (typed) => {
      const reason = newPasswordProblem("reset", typed);
      return reason ? { field: "new_password", reason } : null;
    },
    send: async ({ new_password: password = "" }, { form, visit }) => {
      const { message } = await resetPassword(token, password);
      form.reset();
      updatePanel(visit, { success: message || "Password saved. Sign in with your new password." });
      setTimeout(() => {
        if (isOnShow(visit)) showPanel("login");
      }, SIGN_IN_AFTER_MS);
    },
  });
  return (
    <Panel name="reset-password" title="Choose a new password" subtitle="Enter a new password for your account.">
      <form id="reset-password-form" {...formProps}>
        <input type="hidden" id="reset-token-input" name="token" value={token} />
        <NewPasswordFields form="reset" values={values} />
        <FormError panel="reset-password" id="reset-pw" />
        <FormSuccess panel="reset-password" id="reset-pw" />
        <SubmitButton id="reset-pw-submit-btn" icon="check" isBusy={isBusy} busyLabel="Saving…" isReady={isReady}>
          Save new password
        </SubmitButton>
      </form>
    </Panel>
  );
}

export function ChangePasswordPanel() {
  const { formProps, values, isBusy, isReady } = usePanelForm({
    failure: "Your password wasn't changed. Try again.",
    check: (typed) => {
      const reason = typed.current_password ? newPasswordProblem("change", typed) : "Enter your current password.";
      return reason ? { field: "current_password", reason } : null;
    },
    send: async ({ current_password: current = "", new_password: next = "" }, { form, visit }) => {
      await changePassword(current, next);
      form.reset();
      updatePanel(visit, { success: "Password changed." });
      setTimeout(() => leavePanel(visit), CLOSE_AFTER_MS);
    },
  });
  return (
    <Panel
      name="change-password"
      title="Change password"
      subtitle="Enter your current password, then choose a new one."
    >
      <form id="change-password-form" {...formProps}>
        <CurrentPasswordField id="change-current-password" />
        <NewPasswordFields form="change" values={values} />
        <FormError panel="change-password" id="change-pw" />
        <FormSuccess panel="change-password" id="change-pw" />
        <SubmitButton id="change-pw-submit-btn" icon="key" isBusy={isBusy} busyLabel="Updating..." isReady={isReady}>
          Change password
        </SubmitButton>
      </form>
    </Panel>
  );
}
