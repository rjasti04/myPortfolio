/**
 * Hunter Credential Vault Component (R27).
 *
 * Portal account vault list, step-up modal verification,
 * reveal with 30-second automatic re-masking, and CSV export.
 */

import { authenticatedFetch } from "../auth.js";
import { API_BASE } from "../analytics.js";
import { setSafeText } from "./hunter-gate.js";

export function initVault() {
  const container = document.getElementById("hunter-vault-list");

  async function loadVault() {
    if (!container) return;
    try {
      const res = await authenticatedFetch(`${API_BASE}/hunter/vault/accounts`);
      if (!res.ok) {
        setSafeText(container, "Failed to load credential vault.");
        return;
      }
      const data = await res.json();
      renderVault(data.accounts || data.items || []);
    } catch {
      setSafeText(container, "Error loading vault.");
    }
  }

  async function promptStepUp() {
    const password = window.prompt("Security Step-Up: Enter your account password to verify your identity:");
    if (!password) return false;

    try {
      const res = await authenticatedFetch(`${API_BASE}/hunter/step-up`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ password }),
      });
      return res.ok;
    } catch {
      return false;
    }
  }

  function renderVault(accounts) {
    if (!container) return;
    container.innerHTML = "";

    const headerBar = document.createElement("div");
    headerBar.className = "hunter-vault-actions-bar";

    const exportBtn = document.createElement("button");
    exportBtn.type = "button";
    exportBtn.className = "hunter-btn hunter-btn-secondary hunter-btn-sm";
    exportBtn.textContent = "Export CSV";
    exportBtn.addEventListener("click", async () => {
      const steppedUp = await promptStepUp();
      if (!steppedUp) {
        alert("Step-up authentication required for export.");
        return;
      }
      try {
        const res = await authenticatedFetch(`${API_BASE}/hunter/vault/export`, {
          method: "POST",
        });
        if (res.ok) {
          const blob = await res.blob();
          const url = URL.createObjectURL(blob);
          const a = document.createElement("a");
          a.href = url;
          a.download = `hunter-vault-export-${new Date().toISOString().slice(0, 10)}.csv`;
          document.body.appendChild(a);
          a.click();
          document.body.removeChild(a);
          URL.revokeObjectURL(url);
        } else {
          alert("Export failed.");
        }
      } catch {
        alert("Network error exporting vault.");
      }
    });

    headerBar.appendChild(exportBtn);
    container.appendChild(headerBar);

    if (!accounts || accounts.length === 0) {
      const empty = document.createElement("p");
      empty.className = "text-secondary";
      empty.textContent = "No stored portal accounts yet. Accounts created during applications will appear here.";
      container.appendChild(empty);
      return;
    }

    const grid = document.createElement("div");
    grid.className = "hunter-vault-grid";

    accounts.forEach((acc) => {
      const card = document.createElement("div");
      card.className = "hunter-vault-card";

      const title = document.createElement("h4");
      setSafeText(title, acc.portal_name || acc.portal_domain || "Portal Account");

      const userRow = document.createElement("p");
      userRow.className = "text-secondary text-sm";
      setSafeText(userRow, `Username / Email: ${acc.username || "N/A"}`);

      const secretRow = document.createElement("div");
      secretRow.className = "hunter-secret-row";

      const maskedVal = document.createElement("span");
      maskedVal.className = "hunter-masked-val";
      maskedVal.textContent = "••••••••••••";

      const revealBtn = document.createElement("button");
      revealBtn.type = "button";
      revealBtn.className = "hunter-btn hunter-btn-secondary hunter-btn-sm";
      revealBtn.textContent = "Reveal";

      revealBtn.addEventListener("click", async () => {
        const steppedUp = await promptStepUp();
        if (!steppedUp) {
          alert("Step-up authentication required.");
          return;
        }

        revealBtn.disabled = true;
        try {
          const res = await authenticatedFetch(`${API_BASE}/hunter/vault/accounts/${acc.id}/reveal`, {
            method: "POST",
          });
          if (res.ok) {
            const data = await res.json();
            setSafeText(maskedVal, data.secret || data.password || "(empty)");
            revealBtn.style.display = "none";

            // R27: Re-mask after 30 seconds
            const remaskTimer = setTimeout(() => {
              maskedVal.textContent = "••••••••••••";
              revealBtn.style.display = "inline-block";
              revealBtn.disabled = false;
            }, 30000);
            if (remaskTimer && typeof remaskTimer.unref === "function") {
              remaskTimer.unref();
            }
          } else {
            alert("Failed to reveal secret.");
            revealBtn.disabled = false;
          }
        } catch {
          alert("Error connecting to server.");
          revealBtn.disabled = false;
        }
      });

      secretRow.appendChild(maskedVal);
      secretRow.appendChild(revealBtn);

      card.appendChild(title);
      card.appendChild(userRow);
      card.appendChild(secretRow);
      grid.appendChild(card);
    });

    container.appendChild(grid);
  }

  return { loadVault, promptStepUp };
}
