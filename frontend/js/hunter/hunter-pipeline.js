/**
 * Hunter Pipeline View (R27).
 *
 * Status board, needs-input inbox, status filters, and job URL intake.
 */

import { authenticatedFetch } from "../auth.js";
import { API_BASE } from "../analytics.js";
import { setSafeText } from "./hunter-gate.js";

export function initPipeline({ onSelectReview } = {}) {
  const intakeInput = document.getElementById("hunter-link-input");
  const intakeBtn = document.getElementById("hunter-link-submit-btn");
  const intakeStatus = document.getElementById("hunter-link-status");
  const listContainer = document.getElementById("hunter-pipeline-list");
  const filtersContainer = document.getElementById("hunter-pipeline-filters");

  let allApps = [];
  let currentFilter = "all";

  function setIntakeStatus(text, isError = false) {
    if (!intakeStatus) return;
    intakeStatus.textContent = text;
    intakeStatus.style.color = isError ? "var(--color-error, #f38ba8)" : "var(--color-success, #a6e3a1)";
  }

  async function handleIntake() {
    if (!intakeInput) return;
    const url = intakeInput.value.trim();
    if (!url) return;

    intakeInput.disabled = true;
    if (intakeBtn) intakeBtn.disabled = true;
    setIntakeStatus("Ingesting job and fetching description...");

    try {
      const res = await authenticatedFetch(`${API_BASE}/hunter/links`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ url }),
      });
      if (res.ok) {
        intakeInput.value = "";
        setIntakeStatus("Job posting ingested into pipeline.");
        await loadPipeline();
      } else {
        const err = await res.json().catch(() => ({ detail: "Failed to intake link" }));
        setIntakeStatus(err.detail || "Failed to intake link", true);
      }
    } catch {
      setIntakeStatus("Network error processing link", true);
    } finally {
      intakeInput.disabled = false;
      if (intakeBtn) intakeBtn.disabled = false;
    }
  }

  if (intakeBtn) {
    intakeBtn.addEventListener("click", handleIntake);
  }

  if (intakeInput) {
    intakeInput.addEventListener("keydown", async (e) => {
      if (e.key === "Enter") {
        await handleIntake();
      }
    });
  }

  if (filtersContainer) {
    filtersContainer.addEventListener("click", (e) => {
      const chip = e.target.closest(".hunter-chip");
      if (!chip) return;
      filtersContainer.querySelectorAll(".hunter-chip").forEach((c) => c.classList.remove("active"));
      chip.classList.add("active");
      currentFilter = chip.dataset.filter || "all";
      renderPipeline();
    });
  }

  async function loadPipeline() {
    if (!listContainer) return;
    try {
      const res = await authenticatedFetch(`${API_BASE}/hunter/applications`);
      if (!res.ok) {
        setSafeText(listContainer, "Failed to load pipeline.");
        return;
      }
      const data = await res.json();
      allApps = Array.isArray(data) ? data : (data.applications || data.items || []);
      renderPipeline();
    } catch {
      setSafeText(listContainer, "Error loading pipeline.");
    }
  }

  function filterApps(apps) {
    if (currentFilter === "all") return apps;
    if (currentFilter === "needs_review") {
      return apps.filter((a) => a.status === "needs_review");
    }
    if (currentFilter === "ready_to_apply") {
      return apps.filter((a) => a.status === "ready_to_apply" || a.status === "awaiting_submission");
    }
    if (currentFilter === "applied") {
      return apps.filter((a) => a.status === "applied" || a.status === "submitted");
    }
    if (currentFilter === "interviewing") {
      return apps.filter((a) => a.status === "interviewing");
    }
    if (currentFilter === "archived") {
      return apps.filter((a) => a.status === "rejected" || a.status === "withdrawn" || a.status === "ghosted");
    }
    return apps;
  }

  function renderPipeline() {
    if (!listContainer) return;
    listContainer.innerHTML = "";

    const visibleApps = filterApps(allApps);

    if (!visibleApps || visibleApps.length === 0) {
      const empty = document.createElement("p");
      empty.className = "text-secondary";
      empty.textContent = allApps.length === 0
        ? "No applications discovered yet. Paste a job link above or share from mobile."
        : "No applications found matching the selected filter.";
      listContainer.appendChild(empty);
      return;
    }

    const grid = document.createElement("div");
    grid.className = "hunter-pipeline-grid";

    visibleApps.forEach((app) => {
      const card = document.createElement("div");
      card.className = "hunter-app-card";
      card.dataset.id = app.id;

      const header = document.createElement("div");
      header.className = "hunter-app-header";

      const title = document.createElement("h4");
      const posting = app.posting || {};
      setSafeText(title, app.posting_title || posting.title || app.title || "Untitled Role");

      const badgeGroup = document.createElement("div");
      badgeGroup.style.display = "flex";
      badgeGroup.style.gap = "4px";

      if (app.fit_score != null) {
        const fitBadge = document.createElement("span");
        fitBadge.className = "hunter-badge hunter-badge-info";
        fitBadge.textContent = `${app.fit_score}%`;
        badgeGroup.appendChild(fitBadge);
      }

      const badge = document.createElement("span");
      badge.className = `hunter-status-badge hunter-status-${app.status}`;
      setSafeText(badge, app.status.replace(/_/g, " "));
      badgeGroup.appendChild(badge);

      header.appendChild(title);
      header.appendChild(badgeGroup);

      const company = document.createElement("p");
      company.className = "hunter-app-company";
      setSafeText(company, app.posting_company || posting.company || app.company || "Unknown Company");

      card.appendChild(header);
      card.appendChild(company);

      const actions = document.createElement("div");
      actions.style.display = "flex";
      actions.style.gap = "6px";
      actions.style.marginTop = "auto";
      actions.style.paddingTop = "8px";

      if (app.status === "needs_review" || app.status === "ready_to_apply") {
        const reviewBtn = document.createElement("button");
        reviewBtn.type = "button";
        reviewBtn.className = "hunter-btn hunter-btn-secondary hunter-btn-sm";
        reviewBtn.textContent = "Review Package";
        reviewBtn.addEventListener("click", () => {
          if (typeof onSelectReview === "function") {
            onSelectReview(app.id);
          }
        });
        actions.appendChild(reviewBtn);
      }

      if (app.status === "ready_to_apply" || app.status === "awaiting_submission") {
        const appliedBtn = document.createElement("button");
        appliedBtn.type = "button";
        appliedBtn.className = "hunter-btn hunter-btn-primary hunter-btn-sm";
        appliedBtn.textContent = "I Applied";
        appliedBtn.addEventListener("click", async () => {
          appliedBtn.disabled = true;
          try {
            const res = await authenticatedFetch(`${API_BASE}/hunter/applications/${app.id}/applied`, {
              method: "POST",
            });
            if (res.ok) await loadPipeline();
          } finally {
            appliedBtn.disabled = false;
          }
        });
        actions.appendChild(appliedBtn);
      }

      if (actions.children.length > 0) {
        card.appendChild(actions);
      }

      grid.appendChild(card);
    });

    listContainer.appendChild(grid);
  }

  return { loadPipeline, handleIntake };
}
