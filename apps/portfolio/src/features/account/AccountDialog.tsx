import { type KeyboardEvent, useEffect, useRef } from "react";
import { confirmAction } from "@/app/confirm";
import { Icon } from "@/components/Icon";
import { useDialog } from "@/lib/dialog";
import { DeletePanel, UsernamePanel } from "./AccountPanels";
import { DevicesPanel } from "./DevicesPanel";
import { openMailedLink } from "./mailed-link";
import { titleId } from "./Panel";
import { ChangePasswordPanel, ResetPasswordPanel } from "./PasswordPanels";
import { RegisterPanel } from "./RegisterPanel";
import { ForgotPanel, MagicLinkPanel, SignInPanel, TwoFactorPanel } from "./SignInPanels";
import { TwoFactorManagePanel, TwoFactorSetupPanel } from "./TwoFactorPanels";
import { accountView, closeDialog, type PanelName, showPanel, startOf, useAccountView } from "./view";

export default function AccountDialog() {
  const { isOpen, panel, state } = useAccountView();
  const dialog = useRef<HTMLDivElement>(null);
  const card = useRef<HTMLDivElement>(null);
  useEffect(openMailedLink, []);
  useDialog(dialog, isOpen, {
    onClose: leave,
    initialFocus: () => startOf(panel),
    swipePanel: card,
    ignoresBackdrop: () => Boolean(state.recoveryCodes) || hasInput(panel),
  });
  return (
    <div
      ref={dialog}
      className={isOpen ? "auth-modal-overlay active" : "auth-modal-overlay hidden"}
      id="auth-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby={titleId(panel)}
    >
      <div className="auth-modal-content" ref={card}>
        <button
          type="button"
          className="auth-modal-close dropdown-panel-close"
          id="auth-modal-close"
          aria-label="Close"
          onClick={leave}
        >
          <Icon name="times" />
        </button>
        <Tabs current={panel} />
        <SignInPanel />
        <RegisterPanel />
        <ForgotPanel />
        <ResetPasswordPanel />
        <ChangePasswordPanel />
        <MagicLinkPanel />
        <TwoFactorPanel />
        <TwoFactorSetupPanel />
        <TwoFactorManagePanel />
        <DevicesPanel />
        <DeletePanel />
        <UsernamePanel />
      </div>
    </div>
  );
}

/** Recovery codes are shown once, so one stray key must not be all it takes to lose them. */
async function leave() {
  if (accountView().state.recoveryCodes) {
    const agreed = await confirmAction({
      title: "Close without saving your codes?",
      body: "You haven't confirmed you saved these recovery codes. They are shown only once; after closing, a new set needs your password and an authenticator code.",
      confirmLabel: "Close anyway",
      cancelLabel: "Keep them open",
    });
    if (!agreed) return;
  }
  closeDialog();
}

function hasInput(panel: PanelName): boolean {
  const fields = document.querySelectorAll<HTMLInputElement>(`#auth-tab-${panel} input:not([type="hidden"])`);
  return Array.from(fields).some((field) => field.value !== "" && !field.closest("[hidden]"));
}

const TABS: [panel: PanelName, label: string][] = [
  ["login", "Sign in"],
  ["register", "Create account"],
];

function Tabs({ current }: { current: PanelName }) {
  const isShown = TABS.some(([panel]) => panel === current);

  function onKeyDown(event: KeyboardEvent) {
    const index = TABS.findIndex(([panel]) => panel === current);
    const last = TABS.length - 1;
    const next = {
      ArrowRight: index === last ? 0 : index + 1,
      ArrowLeft: index === 0 ? last : index - 1,
      Home: 0,
      End: last,
    }[event.key];
    const tab = next === undefined ? undefined : TABS[next];
    if (!tab) return;
    event.preventDefault();
    showPanel(tab[0]);
    document.getElementById(`auth-tabbtn-${tab[0]}`)?.focus();
  }

  return (
    <div
      className={isShown ? "auth-modal-tabs" : "auth-modal-tabs hidden"}
      role="tablist"
      aria-label="Sign in or create an account"
      onKeyDown={onKeyDown}
    >
      {TABS.map(([panel, label]) => (
        <button
          key={panel}
          type="button"
          className={panel === current ? "auth-tab active" : "auth-tab"}
          data-tab={panel}
          role="tab"
          id={`auth-tabbtn-${panel}`}
          aria-selected={panel === current}
          aria-controls={`auth-tab-${panel}`}
          tabIndex={panel === current ? undefined : -1}
          onClick={() => showPanel(panel)}
        >
          {label}
        </button>
      ))}
    </div>
  );
}
