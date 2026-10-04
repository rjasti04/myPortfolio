/**
 * Hunter Resumes Component (R27).
 *
 * Lists master resumes, allows uploading/registering new ones,
 * and setting active resume.
 */

import { authenticatedFetch } from "../auth.js";
import { API_BASE } from "../analytics.js";
import { setSafeText } from "./hunter-gate.js";

export function initResumes() {
  const container = document.getElementById("hunter-resumes-list");

  async function loadResumes() {
    if (!container) return;
    try {
      const res = await authenticatedFetch(`${API_BASE}/hunter/documents`);
      if (!res.ok) {
        setSafeText(container, "Failed to load master resumes.");
        return;
      }
      const data = await res.json();
      renderResumes(data.resumes || data.items || (Array.isArray(data) ? data : []));
    } catch {
      setSafeText(container, "Error connecting to server.");
    }
  }

  function renderResumes(resumes) {
    if (!container) return;
    container.innerHTML = "";

    if (!resumes || resumes.length === 0) {
      const empty = document.createElement("p");
      empty.className = "text-secondary";
      empty.textContent = "No master resumes uploaded yet. Upload a Markdown or text resume to begin.";
      container.appendChild(empty);
      return;
    }

    const list = document.createElement("div");
    list.className = "hunter-resumes-grid";

    resumes.forEach((r) => {
      const card = document.createElement("div");
      card.className = "hunter-resume-card";
      card.dataset.id = r.id;

      const header = document.createElement("div");
      header.className = "hunter-resume-header";

      const title = document.createElement("h4");
      setSafeText(title, r.name || r.title || "Master Resume");

      header.appendChild(title);

      if (r.is_active) {
        const activeBadge = document.createElement("span");
        activeBadge.className = "hunter-badge hunter-badge-success";
        activeBadge.textContent = "Active";
        header.appendChild(activeBadge);
      } else {
        const activateBtn = document.createElement("button");
        activateBtn.type = "button";
        activateBtn.className = "hunter-btn hunter-btn-secondary hunter-btn-sm";
        activateBtn.textContent = "Set as Active";
        activateBtn.addEventListener("click", async () => {
          activateBtn.disabled = true;
          try {
            const res = await authenticatedFetch(`${API_BASE}/hunter/documents/${r.id}/activate`, {
              method: "POST",
            });
            if (res.ok) {
              await loadResumes();
            } else {
              alert("Failed to activate resume");
            }
          } catch {
            alert("Network error activating resume");
          } finally {
            activateBtn.disabled = false;
          }
        });
        header.appendChild(activateBtn);
      }

      card.appendChild(header);

      const meta = document.createElement("p");
      meta.className = "text-secondary text-sm";
      setSafeText(meta, `Updated: ${r.updated_at ? new Date(r.updated_at).toLocaleDateString() : "Recently"}`);
      card.appendChild(meta);

      list.appendChild(card);
    });

    container.appendChild(list);
  }

  return { loadResumes };
}
