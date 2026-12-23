import { registerUser } from "@shared/auth/account.ts";
import { Field, NewPasswordFields, newPasswordProblem, UsernameField } from "./fields";
import { FormError, FormSuccess, SubmitButton, usePanelForm } from "./form";
import { Panel } from "./Panel";
import { ResendLink } from "./ResendLink";
import { updatePanel, usePanelState } from "./view";

/**
 * The server answers the same whether or not the address has an account, so
 * this cannot say that one was made. Nobody is signed in yet either: the
 * address has to be confirmed first.
 */
const SENT =
  "Check your inbox. A new address gets a confirmation link; one that already has an account gets a sign-in reminder instead.";

export function RegisterPanel() {
  const { unconfirmed } = usePanelState("register");
  const { formProps, values, isBusy, isReady } = usePanelForm({
    failure: "Couldn't create your account. Try again.",
    check: (typed) => {
      const reason = newPasswordProblem("register", typed);
      return reason ? { field: "password", reason } : null;
    },
    send: async ({ email = "", password = "", username = "" }, { form, visit }) => {
      await registerUser(email, password, username);
      form.reset();
      updatePanel(visit, { success: SENT, unconfirmed: email });
    },
  });
  return (
    <Panel
      name="register"
      role="tabpanel"
      aria-labelledby="auth-tabbtn-register"
      title="Create an account"
      subtitle="Create an account for unlimited AI chat."
    >
      <form id="register-form" {...formProps}>
        <UsernameField
          id="register-username"
          name="username"
          label="Username"
          spellCheck={false}
          feedbackId="register-username-feedback"
          typed={values.username}
        />
        <Field
          id="register-email"
          type="email"
          name="email"
          label="Email"
          autoComplete="email"
          spellCheck={false}
          icon="envelope"
        />
        <NewPasswordFields form="register" values={values} />
        <FormError panel="register" id="register" />
        <FormSuccess panel="register" id="register" />
        {unconfirmed && <ResendLink id="register-resend-verification" email={unconfirmed} />}
        <SubmitButton
          id="register-submit-btn"
          icon="user-plus"
          isBusy={isBusy}
          busyLabel="Loading..."
          isReady={isReady}
        >
          Create account
        </SubmitButton>
        <p className="auth-session-note">
          What an account stores, and who can see it, is in the <a href="/privacy">privacy note</a>.
        </p>
      </form>
    </Panel>
  );
}
