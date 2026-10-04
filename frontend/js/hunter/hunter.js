/**
 * Hunter Personal Job-Application Copilot UI (ADR-027).
 *
 * Enforces role gate (admin or superuser), renders tabs, and wires components.
 */

import { authenticatedFetch, getAuthToken } from "../auth.js";
import { API_BASE } from "../analytics.js";
import { verifyHunterAccess, setSafeText } from "./hunter-gate.js";
import { parseShareParams, handleBookmarkletMessage } from "./hunter-share.js";
import { initPipeline } from "./hunter-pipeline.js";
import { initReview } from "./hunter-review.js";
import { initProfile } from "./hunter-profile.js";
import { initResumes } from "./hunter-resumes.js";
import { initAnswers } from "./hunter-answers.js";
import { initVault } from "./hunter-vault.js";
import { initMail } from "./hunter-mail.js";
import { initDashboard } from "./hunter-dashboard.js";
import { initHunterHeader, renderAccountMenu, renderSignedOutAccount } from "./hunter-header.js";

let currentUser = null;
let currentTab = "pipeline";

let pipelineHandler = null;
let reviewHandler = null;
let profileHandler = null;
let resumesHandler = null;
let answersHandler = null;
let vaultHandler = null;
let mailHandler = null;
let dashboardHandler = null;

export function showState(stateId) {
  const states = ["hunter-state-loading", "hunter-state-signin", "hunter-state-denied", "hunter-state-error", "hunter-state-content"];
  for (const s of states) {
    const el = document.getElementById(s);
    if (el) {
      el.style.display = s === stateId ? "block" : "none";
    }
  }
}

export function selectTab(tabName) {
  currentTab = tabName;
  const navButtons = document.querySelectorAll(".hunter-tab-btn");
  navButtons.forEach((btn) => {
    btn.classList.toggle("active", btn.dataset.tab === tabName);
    btn.setAttribute("aria-selected", btn.dataset.tab === tabName ? "true" : "false");
  });

  const tabPanels = document.querySelectorAll(".hunter-tab-panel");
  tabPanels.forEach((panel) => {
    panel.style.display = panel.id === `tab-${tabName}` ? "block" : "none";
  });

  // Trigger data loader for active tab
  if (tabName === "pipeline" && pipelineHandler) pipelineHandler.loadPipeline();
  else if (tabName === "profile" && profileHandler) profileHandler.loadProfile();
  else if (tabName === "resumes" && resumesHandler) resumesHandler.loadResumes();
  else if (tabName === "answers" && answersHandler) answersHandler.loadAnswers();
  else if (tabName === "vault" && vaultHandler) vaultHandler.loadVault();
  else if (tabName === "mail" && mailHandler) mailHandler.loadMail();
  else if (tabName === "metrics" && dashboardHandler) dashboardHandler.loadMetrics();
}

export async function initHunterPage() {
  showState("hunter-state-loading");
  const token = getAuthToken();

  if (!token) {
    renderSignedOutAccount();
    showState("hunter-state-signin");
    return;
  }

  const access = await verifyHunterAccess(API_BASE, authenticatedFetch, token);
  if (!access.allowed) {
    if (access.reason === "signin") {
      renderSignedOutAccount();
      showState("hunter-state-signin");
    } else if (access.reason === "denied") {
      if (access.user) {
        renderAccountMenu(access.user);
      } else {
        renderSignedOutAccount();
      }
      showState("hunter-state-denied");
    } else {
      showState("hunter-state-error");
    }
    return;
  }

  currentUser = access.user;
  renderAccountMenu(currentUser);
  const userGreeting = document.getElementById("hunter-user-greeting");
  if (userGreeting) {
    setSafeText(userGreeting, currentUser.email || "Hunter");
  }

  // Initialize subcomponents
  pipelineHandler = initPipeline({
    onSelectReview: (appId) => {
      selectTab("review");
      if (reviewHandler) reviewHandler.loadReview(appId);
    },
  });

  reviewHandler = initReview({
    onApproved: () => {
      selectTab("pipeline");
      if (pipelineHandler) pipelineHandler.loadPipeline();
    },
  });

  profileHandler = initProfile();
  resumesHandler = initResumes();
  answersHandler = initAnswers();
  vaultHandler = initVault();
  mailHandler = initMail();
  dashboardHandler = initDashboard();

  showState("hunter-state-content");
  selectTab(currentTab);

  // Check share_target params
  const shared = parseShareParams(window.location.search);
  if (shared.url) {
    const linkInput = document.getElementById("hunter-link-input");
    if (linkInput) {
      linkInput.value = shared.url;
    }
  }
}

function boot() {
  initHunterHeader();

  // Tab click listeners
  const navButtons = document.querySelectorAll(".hunter-tab-btn");
  navButtons.forEach((btn) => {
    btn.addEventListener("click", () => {
      selectTab(btn.dataset.tab);
    });
  });

  // Bookmarklet listener
  window.addEventListener("message", (event) => {
    handleBookmarkletMessage(event, window.location.host, (url) => {
      const linkInput = document.getElementById("hunter-link-input");
      if (linkInput) {
        linkInput.value = url;
      }
    });
  });

  window.addEventListener("auth-changed", () => initHunterPage());

  initHunterPage();
}

if (document.readyState === "loading") {
  document.addEventListener("DOMContentLoaded", boot);
} else {
  boot();
}
