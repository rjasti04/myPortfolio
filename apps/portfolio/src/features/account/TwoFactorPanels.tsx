import { disable2FA, enable2FA, isTwoFactorCode, regenerateRecoveryCodes } from "@shared/auth/account.ts";
import { announceAuthChange, getTokenSubject } from "@shared/auth/tokens.ts";
import { copyText } from "@shared/utils/clipboard.ts";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { showToast } from "@/app/toasts";
import { Icon } from "@/components/Icon";
import { CurrentPasswordField, Field } from "./fields";
import { FormError, FormSuccess, SubmitButton, usePanelForm } from "./form";
import { Panel } from "./Panel";
import { TWO_FACTOR_CODE_HINT } from "./SignInPanels";
import {
  accountView,
  closeDialog,
  isOnShow,
  leavePanel,
  type PanelName,
  showPanel,
  updatePanel,
  useAccountView,
  usePanelState,
} from "./view";

const CLOSE_AFTER_MS = 1500;
const IS_ON = "Two-factor authentication is on.";

/**
 * The server sends the codes once. A visitor who left the panel before they came
 * gets it back, unless somebody else has the account menu by now.
 */
function showCodes(panel: PanelName, visit: number, account: string | null, recoveryCodes: readonly string[]): void {
  if (isOnShow(visit)) updatePanel(visit, { enrolment: undefined, recoveryCodes });
  else if (account && account === getTokenSubject()) showPanel(panel, { recoveryCodes });
}

export function TwoFactorSetupPanel() {
  const { enrolment, recoveryCodes } = usePanelState("2fa-setup");
  // The one box for the codes is here, unless the other panel shows a new set in it.
  const { panel, state, visit: thisVisit } = useAccountView();
  const isBoxElsewhere = panel === "2fa-manage" && Boolean(state.recoveryCodes);
  const { formProps, isBusy } = usePanelForm({
    failure: "Couldn't turn on 2FA. Try again.",
    send: async ({ current_password: password = "", code = "" }, { form, visit }) => {
      const account = getTokenSubject();
      const { recovery_codes: codes } = await enable2FA(password, code);
      form.reset();
      if (codes?.length) {
        showToast(IS_ON, "success");
        announceAuthChange();
        showCodes("2fa-setup", visit, account, codes);
        return;
      }
      updatePanel(visit, { success: IS_ON });
      setTimeout(() => {
        leavePanel(visit);
        announceAuthChange();
      }, CLOSE_AFTER_MS);
    },
  });
  return (
    <Panel
      name="2fa-setup"
      title="Set up two-factor authentication"
      subtitle="Scan the QR code with Google Authenticator or Authy, then enter the 6-digit code it shows."
    >
      <div id="2fa-setup-container" className="twofa-setup" hidden={!enrolment}>
        <div id="2fa-qr-code-wrapper" className="twofa-qr-wrapper">
          <img
            id="2fa-qr-img"
            alt="QR code for your authenticator app"
            className="twofa-qr-img"
            width={180}
            height={180}
            src={enrolment?.qr_code}
          />
        </div>
        <p className="twofa-secret-line">
          Can't scan? Enter this key:{" "}
          <code id="2fa-secret-text" className="twofa-secret-code">
            {enrolment?.secret}
          </code>
        </p>
      </div>
      <form id="2fa-enable-form" hidden={Boolean(recoveryCodes)} {...formProps}>
        <CurrentPasswordField id="2fa-enable-password" />
        <AuthenticatorCodeField id="2fa-enable-code" label="6-digit code" />
        <FormError panel="2fa-setup" id="2fa-enable" />
        <FormSuccess panel="2fa-setup" id="2fa-enable" />
        <SubmitButton icon="shield-halved" isBusy={isBusy} busyLabel="Enabling...">
          Turn on 2FA
        </SubmitButton>
      </form>
      {!isBoxElsewhere && <RecoveryCodes key={thisVisit} codes={recoveryCodes} onDone={closeDialog} />}
    </Panel>
  );
}

/** Six digits. A recovery code does not do here. */
const AuthenticatorCodeField = (field: { id: string; label: string; "aria-invalid"?: boolean }) => (
  <Field
    name="code"
    maxLength={6}
    pattern="[0-9]{6}"
    inputMode="numeric"
    autoComplete="one-time-code"
    icon="key"
    {...field}
  />
);

/** What an account that has a second factor sees. */
export function TwoFactorManagePanel() {
  const { formProps, isBusy, isReady, isWrong } = usePanelForm({
    failure: "Couldn't turn off 2FA. Try again.",
    check: ({ current_password: password, code = "" }) => {
      if (!password) return { field: "current_password", reason: "Enter your current password." };
      return isTwoFactorCode(code) ? null : { field: "code", reason: TWO_FACTOR_CODE_HINT };
    },
    send: async ({ current_password: password = "", code = "" }, { form, visit }) => {
      await disable2FA(password, code.trim());
      form.reset();
      leavePanel(visit);
      showToast("Two-factor authentication is off.", "success");
      announceAuthChange();
    },
  });
  return (
    <Panel
      name="2fa-manage"
      title="Two-factor authentication"
      subtitle="Two-factor authentication is active on this account."
    >
      <div className="twofa-status" role="status">
        <Icon name="shield-halved" className="twofa-status-icon" />
        <span>Protected by an authenticator app</span>
      </div>
      <div className="auth-warning-box">
        <p>
          <strong>Turning 2FA off</strong> removes the second factor from your account and deletes the stored secret, so
          your authenticator entry stops working. To move to a new authenticator, turn off 2FA here and then turn it on
          again.
        </p>
      </div>
      <form id="2fa-disable-form" {...formProps}>
        <CurrentPasswordField id="2fa-disable-password" />
        <Field
          id="2fa-disable-code"
          name="code"
          label="6-digit code or recovery code"
          maxLength={11}
          inputMode="text"
          autoComplete="one-time-code"
          autoCapitalize="none"
          spellCheck={false}
          aria-invalid={isWrong("code")}
          icon="key"
        />
        <FormError panel="2fa-manage" id="2fa-disable" />
        <FormSuccess panel="2fa-manage" id="2fa-disable" />
        <SubmitButton
          id="2fa-disable-submit-btn"
          className="btn auth-submit-btn auth-btn-danger"
          icon="shield-halved"
          isBusy={isBusy}
          busyLabel="Disabling..."
          isReady={isReady}
        >
          Turn off 2FA
        </SubmitButton>
      </form>
      <NewRecoveryCodes />
    </Panel>
  );
}

/** A new set replaces the old one, and takes a code from the authenticator: a recovery code cannot make more. */
function NewRecoveryCodes() {
  const { recoveryCodes } = usePanelState("2fa-manage");
  const [isFormOpen, setIsFormOpen] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const { formProps, isBusy, isWrong } = usePanelForm({
    failure: "Couldn't make new recovery codes. Try again.",
    errorKey: "codesError",
    send: async ({ current_password: password = "", code = "" }, { form, visit }) => {
      const account = getTokenSubject();
      const { recovery_codes: codes } = await regenerateRecoveryCodes(password, code);
      if (!codes?.length) throw new Error("");
      form.reset();
      setIsFormOpen(false);
      showCodes("2fa-manage", visit, account, codes);
    },
  });

  function toggleForm() {
    flushSync(() => setIsFormOpen(!isFormOpen));
    if (!isFormOpen) document.getElementById("2fa-regen-password")?.focus();
  }

  function dismiss() {
    flushSync(() => updatePanel(accountView().visit, { recoveryCodes: undefined }));
    toggle.current?.focus();
  }

  return (
    <>
      <div className="twofa-regen" id="2fa-regen" hidden={Boolean(recoveryCodes)}>
        <button
          type="button"
          className="btn btn-outline auth-submit-btn"
          id="2fa-regen-toggle"
          aria-expanded={isFormOpen}
          aria-controls="2fa-regen-form"
          ref={toggle}
          onClick={toggleForm}
        >
          Regenerate recovery codes <Icon name="rotate-right" />
        </button>
        <form id="2fa-regen-form" hidden={!isFormOpen} {...formProps}>
          <p className="twofa-hint">Your old recovery codes stop working as soon as the new ones are made.</p>
          <Field
            id="2fa-regen-password"
            type="password"
            name="current_password"
            label="Current password"
            autoComplete="current-password"
          />
          <AuthenticatorCodeField
            id="2fa-regen-code"
            label="6-digit authenticator code"
            aria-invalid={isWrong("code")}
          />
          <FormError panel="2fa-manage" id="2fa-regen" errorKey="codesError" />
          <SubmitButton isBusy={isBusy}>Make new codes</SubmitButton>
        </form>
      </div>
      {recoveryCodes && <RecoveryCodes codes={recoveryCodes} onDone={dismiss} />}
    </>
  );
}

const fileOf = (codes: readonly string[]) => `rjasti.com recovery codes. Each works once.\n\n${codes.join("\n")}\n`;

function download(codes: readonly string[]): void {
  const url = URL.createObjectURL(new Blob([fileOf(codes)], { type: "text/plain" }));
  const link = document.createElement("a");
  link.href = url;
  link.download = "rjasti-recovery-codes.txt";
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 0);
}

/** The server sends the codes once, so they stay until the visitor says they are saved. */
function RecoveryCodes({ codes, onDone }: { codes?: readonly string[]; onDone: () => void }) {
  const title = useRef<HTMLHeadingElement>(null);
  const [status, setStatus] = useState("");
  const isShown = Boolean(codes);

  useEffect(() => {
    if (isShown) title.current?.focus();
  }, [isShown]);

  async function copy() {
    try {
      await copyText(fileOf(codes ?? []));
      setStatus("Copied.");
    } catch {
      setStatus("Couldn't copy. Download them or write them down.");
    }
  }

  return (
    <section className="twofa-codes" id="2fa-codes" aria-labelledby="2fa-codes-title" hidden={!isShown}>
      <h4 id="2fa-codes-title" tabIndex={-1} ref={title}>
        Save your recovery codes
      </h4>
      <p className="twofa-hint">
        Each code works once. If you lose your authenticator, one of these is your way back in. Store them somewhere
        safe: they won't be shown again.
      </p>
      <ol className="twofa-codes-list" id="2fa-codes-list">
        {codes?.map((code) => (
          <li key={code}>
            <code>{code}</code>
          </li>
        ))}
      </ol>
      <div className="twofa-codes-actions">
        <button type="button" className="btn btn-outline" id="2fa-codes-copy" onClick={copy}>
          Copy
        </button>
        <button type="button" className="btn btn-outline" id="2fa-codes-download" onClick={() => download(codes ?? [])}>
          Download .txt
        </button>
      </div>
      <p className="twofa-hint" role="status" id="2fa-codes-status">
        {status}
      </p>
      <button type="button" className="btn btn-accent auth-submit-btn" id="2fa-codes-done" onClick={onDone}>
        I've saved these
      </button>
    </section>
  );
}
