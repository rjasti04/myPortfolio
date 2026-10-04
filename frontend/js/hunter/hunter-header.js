/**
 * Header and account menu wiring for Hunter application.
 *
 * Provides identical chrome to the SPA and Admin Panel: theme, theme customizer,
 * header navigation controls, and the account disclosure dropdown.
 */

import { initTheme } from "../theme.js";
import { initThemeCustomizer } from "../theme-customizer.js";
import { closeAllDropdowns, initHeaderControls } from "../navigation.js";
import { el, icon } from "../admin-ui.js";
import { logoutUser } from "../auth.js";

let menuListeners = null;

export function initHunterHeader() {
  initTheme();
  initHeaderControls();
  initThemeCustomizer();
}

export function renderSignedOutAccount() {
  const container = document.getElementById("nav-auth-container");
  if (!container) return;

  const link = el("a", "header-icon-btn nav-auth-btn");
  link.id = "nav-login-btn";
  link.href = "/";
  link.title = "Log In";
  link.setAttribute("aria-label", "Log in on the portfolio");
  link.appendChild(icon("right-to-bracket"));
  container.replaceChildren(link);
}

export function renderAccountMenu(user, { onLogout } = {}) {
  menuListeners?.abort();
  menuListeners = new AbortController();
  const { signal } = menuListeners;
  const container = document.getElementById("nav-auth-container");
  if (!container || !user) return;

  const name = user.username || user.email;
  const button = el("button", "nav-user-profile");
  button.type = "button";
  button.id = "nav-user-btn";
  button.setAttribute("aria-expanded", "false");
  button.setAttribute("aria-controls", "nav-user-dropdown");
  button.setAttribute("aria-label", `Account menu for ${name}`);
  button.title = `Account menu for ${name}`;
  const initial = el("span", "nav-user-icon", (name || "?").charAt(0).toUpperCase());
  initial.setAttribute("aria-hidden", "true");
  button.appendChild(initial);

  const dropdown = el("div", "nav-user-dropdown");
  dropdown.id = "nav-user-dropdown";

  const adminLink = el("a", "nav-dropdown-item");
  adminLink.id = "nav-admin-btn";
  adminLink.href = "/admin";
  adminLink.append(icon("chart-line"), " Admin Panel");

  const hunterLink = el("a", "nav-dropdown-item");
  hunterLink.id = "nav-hunter-btn";
  hunterLink.href = "/hunter";
  hunterLink.setAttribute("aria-current", "page");
  hunterLink.append(icon("crosshairs"), " Hunter");

  const home = el("a", "nav-dropdown-item");
  home.href = "/";
  home.append(icon("home"), " Back to portfolio");

  const logout = el("button", "nav-dropdown-item");
  logout.type = "button";
  logout.id = "nav-logout-btn";
  logout.append(icon("right-from-bracket"), " Logout");

  dropdown.append(adminLink, hunterLink, home, logout);
  container.replaceChildren(button, dropdown);

  const items = () => [...dropdown.querySelectorAll(".nav-dropdown-item")];
  const close = ({ restoreFocus = false } = {}) => {
    dropdown.classList.remove("show");
    button.setAttribute("aria-expanded", "false");
    if (restoreFocus) button.focus();
  };

  button.addEventListener("click", (event) => {
    event.stopPropagation();
    if (dropdown.classList.contains("show")) {
      close();
      return;
    }
    closeAllDropdowns();
    dropdown.classList.add("show");
    button.setAttribute("aria-expanded", "true");
    requestAnimationFrame(() => items()[0]?.focus());
  });

  dropdown.addEventListener("keydown", (event) => {
    const list = items();
    const index = list.indexOf(document.activeElement);
    let next = null;
    if (event.key === "ArrowDown") next = list[(index + 1) % list.length];
    else if (event.key === "ArrowUp") next = list[(index - 1 + list.length) % list.length];
    else if (event.key === "Home") next = list[0];
    else if (event.key === "End") next = list[list.length - 1];
    else if (event.key === "Escape") {
      close({ restoreFocus: true });
      return;
    }
    if (!next) return;
    event.preventDefault();
    next.focus();
  });

  dropdown.addEventListener("focusout", (event) => {
    const to = event.relatedTarget;
    if (!to || dropdown.contains(to) || to === button) return;
    close();
  });

  document.addEventListener(
    "click",
    (event) => {
      if (!dropdown.contains(event.target) && !button.contains(event.target)) close();
    },
    { signal }
  );

  logout.addEventListener("click", async () => {
    close();
    if (onLogout) onLogout();
    await logoutUser();
    window.location.assign("/");
  });
}
