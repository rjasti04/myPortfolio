/**
 * Admin panel entry point.
 *
 * Checks /auth/me before requesting or displaying any admin data. A
 * signed-out visitors see a sign-in state and non-admins are denied; the
 * owner analytics panel is only built after the role is confirmed.
 * The server enforces the same check on every admin API endpoint —
 * this is a UX gate, not a security boundary.
 */

import { API_BASE } from "./analytics.js";
import { authenticatedFetch, getAuthToken, isRejectedResponse, logoutUser } from "./auth.js";
import { initTheme } from "./theme.js";
import { initAdminUsers } from "./admin-users.js";
import { initOwnerAnalytics } from "./owner-analytics.js";
import { escapeHTML, showToast } from "./utils.js";

let logoutBound = false;

function showState(id) {
  for (const el of document.querySelectorAll(".admin-state")) {
    el.hidden = el.id !== id;
  }
}

function clearPrivateContent() {
  const analytics = document.getElementById("act-owner");
  if (analytics) {
    analytics.hidden = true;
    analytics.replaceChildren();
  }
  const users = document.getElementById("admin-user-management");
  const userRoot = document.getElementById("admin-users-root");
  if (users) users.hidden = true;
  if (userRoot) userRoot.replaceChildren();
}

async function setupLogout() {
  const button = document.getElementById("admin-logout-btn");
  if (!button || logoutBound) return;
  logoutBound = true;
  button.addEventListener("click", async () => {
    clearPrivateContent();
    await logoutUser();
    showToast("Signed out.", "success");
    window.location.href = "/";
  });
}

export async function initAdminPage() {
  clearPrivateContent();
  initTheme();
  setupLogout();

  if (!getAuthToken()) {
    showState("admin-state-signin");
    return;
  }

  showState("admin-state-loading");

  try {
    const res = await authenticatedFetch(`${API_BASE}/auth/me`);
    if (!res.ok) {
      if (isRejectedResponse(res)) {
        showState("admin-state-signin");
      } else {
        showState("admin-state-error");
      }
      return;
    }

    const user = await res.json();
    if (user.role !== "admin" && user.role !== "superuser") {
    clearPrivateContent();
      showState("admin-state-denied");
      return;
    }

    // Populate the username initial in the header button.
    const initial = (user.username || user.email).charAt(0).toUpperCase();
    const iconEl = document.getElementById("admin-user-icon");
    if (iconEl) iconEl.textContent = escapeHTML(initial);
    const authContainer = document.getElementById("admin-nav-auth");
    if (authContainer) authContainer.hidden = false;

    showState("admin-state-content");
    await Promise.all([
      initOwnerAnalytics({ isAdmin: user.role === "admin" }),
      user.role === "admin" ? initAdminUsers() : Promise.resolve(),
    ]);
  } catch {
    clearPrivateContent();
    showState("admin-state-error");
  }
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", initAdminPage);
} else {
  initAdminPage();
}
