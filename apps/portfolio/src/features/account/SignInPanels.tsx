import { ApiError, errorMessageFor } from "@shared/api-client/errors.ts";
import { isTwoFactorCode, loginUser, requestMagicLink, requestPasswordReset, verify2FA } from "@shared/auth/account.ts";
import { showToast } from "@/app/toasts";
import { Icon } from "@/components/Icon";
import { Field, PasswordField } from "./fields";
import { FormError, FormSuccess, SubmitButton, usePanelForm } from "./form";
import { BackToSignIn, Panel } from "./Panel";
import { ResendLink } from "./ResendLink";
import { finishSignIn } from "./user";
import { isOnShow, showPanel, updatePanel, usePanelState } from "./view";

export const TWO_FACTOR_CODE_HINT = "Enter the 6-digit code from your authenticator, or a recovery code.";

export function SignInPanel() {
  const { unconfirmed } = usePanelState("login");
  const { formProps, isBusy } = usePanelForm({
    failure: "Couldn't sign you in. Try again.",
    send: async ({ identifier = "", password = "" }, { visit }) => {
      try {
        const result = await loginUser(identifier, password);
        if (result.requires_2fa) {
          // This form stays filled in: after a wrong code it is sent again.
          if (isOnShow(visit)) showPanel("2fa-verify", { token: result.pre_auth_token ?? "" });
          return;
        }
      } catch (error) {
        // Saying what is wrong without offering the way out would be a dead end.
        if (error instanceof ApiError && error.needsEmailVerification && identifier.includes("@")) {
          updatePanel(visit, { unconfirmed: identifier });
        }
        throw error;
      }
      finishSignIn();
      showToast("Signed in.", "success");
    },
  });
  return (
    <Panel
      name="login"
      role="tabpanel"
      aria-labelledby="auth-tabbtn-login"
      title="Sign in"
      subtitle="Sign in for unlimited AI chat."
    >
      <form id="login-form" {...formProps}>
        <Field
          id="login-email"
          name="identifier"
          label="Email or username"
          autoComplete="username"
          spellCheck={false}
          icon="user"
        />
        <PasswordField id="login-password" name="password" label="Password" autoComplete="current-password">
          <div className="forgot-password-link-wrapper">
            <button
              type="button"
              className="forgot-password-link"
              id="forgot-password-trigger"
              onClick={() => showPanel("forgot")}
            >
              Forgot password?
            </button>
            <button
              type="button"
              className="forgot-password-link magic-link-trigger"
              id="magic-link-trigger"
              onClick={() => showPanel("magic-link")}
            >
              Email me a sign-in link <Icon name="wand-magic-sparkles" />
            </button>
          </div>
        </PasswordField>
        <FormError panel="login" id="login" />
        {unconfirmed && <ResendLink id="login-resend-verification" email={unconfirmed} />}
        <SubmitButton icon="right-to-bracket" isBusy={isBusy} busyLabel="Loading...">
          Sign in
        </SubmitButton>
      </form>
    </Panel>
  );
}

/** The second step of signing in, for an account that has one. */
export function TwoFactorPanel() {
  const { token = "" } = usePanelState("2fa-verify");
  const { formProps, isBusy, isWrong } = usePanelForm({
    failure: "Invalid 2FA code.",
    // Checked here, because the server lets the first step be used only once, whatever the code.
    check: ({ code = "" }) => (isTwoFactorCode(code) ? null : { field: "code", reason: TWO_FACTOR_CODE_HINT }),
    send: async ({ code = "" }, { form, visit }) => {
      try {
        await verify2FA(token, code.trim());
      } catch (error) {
        form.reset();
        const reason = errorMessageFor(error, "Invalid 2FA code.");
        if (isOnShow(visit)) showPanel("login", { error: `${reason} Sign in again.` });
        return;
      }
      finishSignIn();
      showToast("Signed in.", "success");
    },
  });
  return (
    <Panel
      name="2fa-verify"
      title="Two-factor authentication"
      subtitle="Enter the 6-digit verification code from your authenticator app."
    >
      <form id="2fa-verify-form" {...formProps}>
        <input type="hidden" id="2fa-pre-auth-token-input" value={token} />
        <Field
          id="2fa-verify-code"
          name="code"
          label="6-digit code or recovery code"
          maxLength={11}
          inputMode="text"
          autoComplete="one-time-code"
          autoCapitalize="none"
          spellCheck={false}
          aria-describedby="2fa-verify-hint"
          aria-invalid={isWrong("code")}
          icon="shield-halved"
        >
          <p className="twofa-hint" id="2fa-verify-hint">
            Lost your authenticator? Enter one of your recovery codes.
          </p>
        </Field>
        <FormError panel="2fa-verify" id="2fa-verify" />
        <SubmitButton icon="check" isBusy={isBusy} busyLabel="Verifying...">
          Verify and sign in
        </SubmitButton>
        <BackToSignIn id="2fa-back-to-login-trigger" />
      </form>
    </Panel>
  );
}

export function MagicLinkPanel() {
  const { formProps, isBusy } = usePanelForm({
    failure: "Couldn't send the sign-in link. Try again.",
    send: async ({ email = "" }, { form, visit }) => {
      await requestMagicLink(email);
      form.reset();
      updatePanel(visit, { success: "If that email has an account, a sign-in link is on its way." });
    },
  });
  return (
    <Panel name="magic-link" title="Sign in with an email link" subtitle="We'll email you a link that signs you in.">
      <form id="magic-link-form" {...formProps}>
        <Field id="magic-link-email" type="email" name="email" label="Email" icon="envelope" />
        <FormError panel="magic-link" id="magic-link" />
        <FormSuccess panel="magic-link" id="magic-link" />
        <SubmitButton icon="wand-magic-sparkles" isBusy={isBusy} busyLabel="Sending…">
          Email me a sign-in link
        </SubmitButton>
        <BackToSignIn id="magic-back-to-login-trigger" />
      </form>
    </Panel>
  );
}

export function ForgotPanel() {
  const { formProps, isBusy } = usePanelForm({
    failure: "Couldn't send the reset link. Try again.",
    send: async ({ email = "" }, { form, visit }) => {
      await requestPasswordReset(email);
      form.reset();
      updatePanel(visit, { success: "If that email has an account, a reset link is on its way." });
    },
  });
  return (
    <Panel
      name="forgot"
      title="Reset your password"
      subtitle="Enter your email and we'll send you a link to reset your password."
    >
      <form id="forgot-form" {...formProps}>
        <Field
          id="forgot-email"
          type="email"
          name="email"
          label="Email"
          autoComplete="email"
          spellCheck={false}
          icon="envelope"
        />
        <FormError panel="forgot" id="forgot" />
        <FormSuccess panel="forgot" id="forgot" />
        <SubmitButton icon="paper-plane" isBusy={isBusy} busyLabel="Sending…">
          Send reset link
        </SubmitButton>
        <BackToSignIn id="back-to-login-trigger" />
      </form>
    </Panel>
  );
}
