import { changeUsername, deleteAccount, logoutUser } from "@shared/auth/account.ts";
import { announceAuthChange } from "@shared/auth/tokens.ts";
import { showToast } from "@/app/toasts";
import { Icon } from "@/components/Icon";
import { CurrentPasswordField, Field, UsernameField } from "./fields";
import { FormError, FormSuccess, SubmitButton, usePanelForm } from "./form";
import { Panel } from "./Panel";
import { leavePanel, updatePanel } from "./view";

export function UsernamePanel() {
  const { formProps, values, isBusy } = usePanelForm({
    failure: "Couldn't update username. Try again.",
    send: async ({ username = "" }, { form, visit }) => {
      if (!username.trim()) return;
      await changeUsername(username);
      form.reset();
      leavePanel(visit);
      showToast("Username updated.", "success");
      announceAuthChange();
    },
  });
  return (
    <Panel
      name="username"
      role="tabpanel"
      aria-labelledby="auth-title-username"
      title="Change username"
      subtitle="Pick a unique handle for your account."
    >
      <form id="username-form" {...formProps}>
        <UsernameField
          id="username-input"
          name="username"
          label="New username"
          feedbackId="username-feedback"
          typed={values.username}
        />
        <FormError panel="username" id="username" />
        <FormSuccess panel="username" id="username" />
        <SubmitButton id="username-submit-btn" icon="check" isBusy={isBusy} busyLabel="Saving...">
          Save username
        </SubmitButton>
      </form>
    </Panel>
  );
}

const SIGN_OUT_AFTER_MS = 1800;

export function DeletePanel() {
  const { formProps, isBusy, isReady } = usePanelForm({
    failure: "Your account wasn't deleted. Try again.",
    check: ({ current_password: password, confirm_phrase: phrase = "" }) => {
      if (!password) return { field: "current_password", reason: "Enter your current password." };
      const isConfirmed = phrase.trim().toUpperCase() === "DELETE";
      return isConfirmed ? null : { field: "current_password", reason: "Type DELETE to confirm." };
    },
    send: async ({ current_password: password = "", confirm_phrase: phrase = "" }, { form, visit }) => {
      const { message } = await deleteAccount(password, phrase);
      form.reset();
      updatePanel(visit, { success: message || "Account deactivated. Sign in within 30 days to restore it." });
      setTimeout(() => {
        leavePanel(visit);
        void logoutUser();
      }, SIGN_OUT_AFTER_MS);
    },
  });
  return (
    <Panel
      name="delete-account"
      titleClass="auth-heading-danger"
      title={
        <>
          <Icon name="triangle-exclamation" /> Delete account
        </>
      }
    >
      <div className="auth-warning-box">
        <p>
          <strong>Warning:</strong> Your account is deactivated and you're signed out right away. Sign in within{" "}
          <strong>30 days</strong> to restore it. After that it's deleted for good.
        </p>
      </div>
      <form id="delete-account-form" {...formProps}>
        <CurrentPasswordField id="delete-current-password" />
        <Field
          id="delete-confirm-phrase"
          name="confirm_phrase"
          label="Type DELETE to confirm"
          autoComplete="off"
          icon="trash-can"
        />
        <FormError panel="delete-account" id="delete-account" />
        <FormSuccess panel="delete-account" id="delete-account" />
        <SubmitButton
          id="delete-account-submit-btn"
          className="btn auth-submit-btn auth-btn-danger"
          icon="trash-can"
          isBusy={isBusy}
          busyLabel="Deleting…"
          isReady={isReady}
        >
          Delete account
        </SubmitButton>
      </form>
    </Panel>
  );
}
