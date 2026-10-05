/**
 * Hunter Profile & Mode Settings (R27).
 *
 * Configures application mode (Phase 2 auto modes disabled),
 * pace limits, rewrite level, and candidate professional details.
 */

import { authenticatedFetch } from "../auth.js";
import { API_BASE } from "../analytics.js";
import { setSafeText } from "./hunter-gate.js";

export function initProfile() {
  const modeSelect = document.getElementById("hunter-mode-select");
  const paceInput = document.getElementById("hunter-pace-max");
  const rewriteSelect = document.getElementById("hunter-rewrite-level");
  const titleInput = document.getElementById("hunter-current-title");
  const employerInput = document.getElementById("hunter-current-employer");
  const saveBtn = document.getElementById("hunter-profile-save-btn");
  const statusEl = document.getElementById("hunter-profile-status");

  function setStatus(text, isError = false) {
    if (!statusEl) return;
    setSafeText(statusEl, text);
    statusEl.style.color = isError ? "var(--color-error, #f38ba8)" : "var(--color-success, #a6e3a1)";
  }

  async function loadProfile() {
    try {
      const res = await authenticatedFetch(`${API_BASE}/hunter/profile`);
      if (res.ok) {
        const profile = await res.json();
        const mode = profile.apply_mode || profile.mode;
        if (modeSelect && mode) {
          modeSelect.value = mode;
        }
        if (paceInput && profile.pace_max_per_day != null) {
          paceInput.value = profile.pace_max_per_day;
        }
        if (rewriteSelect && profile.default_rewrite_level != null) {
          rewriteSelect.value = String(profile.default_rewrite_level);
        }
        if (titleInput && profile.current_title) {
          titleInput.value = profile.current_title;
        }
        if (employerInput && profile.current_employer) {
          employerInput.value = profile.current_employer;
        }
      }
    } catch {
      // Profile defaults applied
    }
  }

  if (saveBtn) {
    saveBtn.addEventListener("click", async () => {
      saveBtn.disabled = true;
      setStatus("Saving settings...");

      try {
        const payload = {
          apply_mode: modeSelect ? modeSelect.value : "copilot",
        };

        if (paceInput && paceInput.value) {
          const paceVal = parseInt(paceInput.value, 10);
          if (!isNaN(paceVal) && paceVal >= 1 && paceVal <= 25) {
            payload.pace_max_per_day = paceVal;
          }
        }

        if (rewriteSelect && rewriteSelect.value) {
          payload.default_rewrite_level = parseInt(rewriteSelect.value, 10);
        }

        if (titleInput && titleInput.value.trim()) {
          payload.current_title = titleInput.value.trim();
        }

        if (employerInput && employerInput.value.trim()) {
          payload.current_employer = employerInput.value.trim();
        }

        const res = await authenticatedFetch(`${API_BASE}/hunter/profile`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });

        if (res.ok) {
          setStatus("Settings saved successfully.");
        } else {
          const err = await res.json().catch(() => ({ detail: "Failed to save" }));
          setStatus(err.detail || "Error saving profile.", true);
        }
      } catch {
        setStatus("Network error saving profile.", true);
      } finally {
        saveBtn.disabled = false;
      }
    });
  }

  return { loadProfile };
}
