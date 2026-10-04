/**
 * Hunter Pipeline View (R27).
 *
 * Status board, needs-input inbox, and job URL intake.
 */

import { authenticatedFetch } from "../auth.js";
import { API_BASE } from "../analytics.js";
import { setSafeText } from "./hunter-gate.js";

export function initPipeline({ onSelectReview }) {
  const intakeInput = document.getElementById("hunter-link-input");
  const listContainer = document.getElementById("hunter-pipeline-list");

  if (intakeInput) {
    intakeInput.addEventListener("keydown", async (e) => {
      if (e.key === "Enter") {
        const url = intakeInput.value.trim();
        if (!url) return;
        intakeInput.disabled = true;
        try {
          const res = await authenticatedFetch(`${API_BASE}/hunter/links`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ url }),
          });
          if (res.ok) {
            intakeInput.value = "";
            await loadPipeline();
          } else {
            const err = await res.json().catch(() => ({ detail: "Failed to intake link" }));
            alert(err.detail || "Failed to intake link");
          }
        } catch {
          alert("Network error processing link");
        } finally {
          intakeInput.disabled = false;
        }
      }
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
      renderPipeline(data.applications || data.items || (Array.isArray(data) ? data : []));
    } catch {
      setSafeText(listContainer, "Error loading pipeline.");
    }
  }

  function renderPipeline(apps) {
    if (!listContainer) return;
    listContainer.innerHTML = "";

    if (!apps || apps.length === 0) {
      const empty = document.createElement("p");
      empty.className = "text-secondary";
      empty.textContent = "No applications discovered yet. Paste a job link above or share from mobile.";
      listContainer.appendChild(empty);
      return;
    }

    const grid = document.createElement("div");
    grid.className = "hunter-pipeline-grid";

    apps.forEach((app) => {
      const card = document.createElement("div");
      card.className = "hunter-app-card";
      card.dataset.id = app.id;

      const header = document.createElement("div");
      header.className = "hunter-app-header";

      const title = document.createElement("h4");
      setSafeText(title, app.posting_title || app.title || "Untitled Role");

      const badge = document.createElement("span");
      badge.className = `hunter-status-badge hunter-status-${app.status}`;
      setSafeText(badge, app.status);

      header.appendChild(title);
      header.appendChild(badge);

      const company = document.createElement("p");
      company.className = "hunter-app-company";
      setSafeText(company, app.posting_company || app.company || "Unknown Company");

      card.appendChild(header);
      card.appendChild(company);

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
        card.appendChild(reviewBtn);
      }

      grid.appendChild(card);
    });

    listContainer.appendChild(grid);
  }

  return { loadPipeline };
}
