/**
 * Hunter Profile & Mode Settings (R27).
 *
 * Configures application mode (Phase 2 auto modes disabled),
 * pace, rewrite level, and regions.
 */

import { authenticatedFetch } from "../auth.js";
import { API_BASE } from "../analytics.js";
import { setSafeText } from "./hunter-gate.js";

export function initProfile() {
  const modeSelect = document.getElementById("hunter-mode-select");
  const saveBtn = document.getElementById("hunter-profile-save-btn");
  const statusEl = document.getElementById("hunter-profile-status");

  async function loadProfile() {
    try {
      const res = await authenticatedFetch(`${API_BASE}/hunter/profile`);
      if (res.ok) {
        const profile = await res.json();
        if (modeSelect && profile.mode) {
          modeSelect.value = profile.mode;
        }
      }
    } catch {
      // Profile defaults applied
    }
  }

  if (saveBtn) {
    saveBtn.addEventListener("click", async () => {
      saveBtn.disabled = true;
      if (statusEl) setSafeText(statusEl, "Saving...");

      try {
        const payload = {
          mode: modeSelect ? modeSelect.value : "copilot",
        };
        const res = await authenticatedFetch(`${API_BASE}/hunter/profile`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });

        if (res.ok) {
          if (statusEl) setSafeText(statusEl, "Settings saved.");
        } else {
          const err = await res.json().catch(() => ({ detail: "Failed to save" }));
          if (statusEl) setSafeText(statusEl, err.detail || "Error saving profile.");
        }
      } catch {
        if (statusEl) setSafeText(statusEl, "Network error saving profile.");
      } finally {
        saveBtn.disabled = false;
      }
    });
  }

  return { loadProfile };
}
