import { logoutUser } from "@shared/auth/account.ts";
import { ADMIN_PAGE_PERMISSIONS, holds, holdsAny } from "@shared/auth/permissions.ts";
import type { User } from "@shared/types/auth.ts";
import { type FocusEvent, type KeyboardEvent, useEffect, useRef } from "react";
import { closePanel, togglePanel, useOpenPanel, usePanelDismissal } from "@/app/panels";
import { showToast } from "@/app/toasts";
import { Icon } from "@/components/Icon";
import { openDevices, openEnrolment } from "./open";
import { useUser, watchUser } from "./user";
import { showPanel } from "./view";

/** Signing in, or the account menu of who is signed in. */
export default function AccountMenu() {
  const user = useUser();
  const isOpen = useOpenPanel() === "account";
  const trigger = useRef<HTMLButtonElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  useEffect(watchUser, []);
  // Tab leaves the menu, which closes it.
  usePanelDismissal(isOpen, menu, trigger, { trapsTab: false });

  useEffect(() => {
    if (!isOpen) return;
    // The menu goes with the user, and must not leave the page dimmed behind it.
    if (!user) return closePanel();
    // It cannot take focus until its styles make it visible.
    const frame = requestAnimationFrame(() => itemsOf(menu.current)[0]?.focus());
    return () => cancelAnimationFrame(frame);
  }, [isOpen, user]);

  function onBlur({ relatedTarget }: FocusEvent) {
    // Safari does not focus a button that is clicked, so nothing at all may have the focus next.
    if (!relatedTarget || relatedTarget === trigger.current || menu.current?.contains(relatedTarget)) return;
    closePanel();
  }

  /** A dialog gives focus back to what had it, and the menu will be gone by then. */
  function choose(action: () => unknown) {
    closePanel();
    trigger.current?.focus();
    void action();
  }

  async function leave() {
    await logoutUser();
    showToast("Signed out.", "success");
    if (document.activeElement === document.body) trigger.current?.focus();
  }

  const label = user ? `Account menu for ${nameOf(user)}` : "Sign in";
  return (
    <div className={isOpen ? "nav-auth-container is-open" : "nav-auth-container"} id="nav-auth-container">
      {/* The same button either way, so that signing in or out does not take the focus from it. */}
      <button
        type="button"
        ref={trigger}
        title={label}
        aria-label={label}
        {...(user
          ? {
              className: "nav-user-profile",
              id: "nav-user-btn",
              "aria-expanded": isOpen,
              "aria-controls": "nav-user-dropdown",
              onClick: () => togglePanel("account"),
            }
          : {
              className: "header-icon-btn nav-auth-btn",
              id: "nav-login-btn",
              onClick: () => showPanel("login"),
            })}
      >
        {user ? (
          <span className="nav-user-icon" aria-hidden="true">
            {nameOf(user).charAt(0).toUpperCase()}
          </span>
        ) : (
          <Icon name="right-to-bracket" />
        )}
      </button>
      {user && (
        <div
          className={isOpen ? "nav-user-dropdown show" : "nav-user-dropdown"}
          id="nav-user-dropdown"
          ref={menu}
          onKeyDown={moveFocus}
          onBlur={onBlur}
        >
          <div className="nav-user-dropdown-container">
            <p className="nav-dropdown-head">
              Signed in as <strong id="nav-user-email">{nameOf(user)}</strong>
            </p>
            <StaffLinks user={user} />
            <Item id="nav-username-btn" icon="user" onClick={() => choose(() => showPanel("username"))}>
              {user.username ? "Change username" : "Set username"}
            </Item>
            <Item id="nav-change-pw-btn" icon="key" onClick={() => choose(() => showPanel("change-password"))}>
              Change password
            </Item>
            <Item
              id="nav-2fa-btn"
              icon="shield-halved"
              onClick={() => choose(user.is_totp_enabled ? () => showPanel("2fa-manage") : openEnrolment)}
            >
              {user.is_totp_enabled ? "Manage 2FA" : "Set up 2FA"}
            </Item>
            <Item id="nav-sessions-btn" icon="laptop" onClick={() => choose(openDevices)}>
              Signed-in devices
            </Item>
            <hr className="nav-dropdown-sep" />
            <Item id="nav-logout-btn" icon="right-from-bracket" onClick={leave}>
              Sign out
            </Item>
            <hr className="nav-dropdown-sep" />
            <Item
              id="nav-delete-account-btn"
              icon="trash-can"
              className="nav-dropdown-item nav-dropdown-item--danger"
              onClick={() => choose(() => showPanel("delete-account"))}
            >
              Delete account
            </Item>
          </div>
        </div>
      )}
    </div>
  );
}

const nameOf = (user: User): string => user.username || user.email;

const itemsOf = (menu: HTMLElement | null) =>
  Array.from(menu?.querySelectorAll<HTMLElement>(".nav-dropdown-item") ?? []);

function moveFocus(event: KeyboardEvent<HTMLElement>): void {
  const items = itemsOf(event.currentTarget);
  const index = items.findIndex((item) => item === document.activeElement);
  const next = {
    ArrowDown: items[(index + 1) % items.length],
    ArrowUp: items.at(index - 1),
    Home: items[0],
    End: items.at(-1),
  }[event.key];
  if (!next) return;
  event.preventDefault();
  next.focus();
}

interface ItemProps {
  id: string;
  icon: string;
  className?: string;
  onClick: () => void;
  children: string;
}

const Item = ({ id, icon, className = "nav-dropdown-item", onClick, children }: ItemProps) => (
  <button type="button" className={className} id={id} onClick={onClick}>
    <Icon name={icon} /> {children}
  </button>
);

/** Offered to those who may use them. Each page asks the API again before it shows anything. */
function StaffLinks({ user }: { user: User }) {
  const links = [
    holdsAny(user, ADMIN_PAGE_PERMISSIONS) && {
      id: "nav-admin-btn",
      href: "/admin",
      icon: "chart-line",
      text: "Admin",
    },
    holds(user, "hunter") && { id: "nav-hunter-btn", href: "/hunter.html", icon: "briefcase", text: "Hunter" },
    holds(user, "quant") && { id: "nav-quant-btn", href: "/quant/", icon: "scale-balanced", text: "Quant" },
  ].filter((link) => link !== false);
  if (!links.length) return null;
  return (
    <>
      {links.map(({ id, href, icon, text }) => (
        <a key={id} href={href} className="nav-dropdown-item" id={id}>
          <Icon name={icon} /> {text}
        </a>
      ))}
      <hr className="nav-dropdown-sep" />
    </>
  );
}
