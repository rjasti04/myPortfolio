/**
 * Hunter Credential Vault Component (R27).
 *
 * Portal account vault list, step-up modal verification,
 * reveal with 30-second automatic re-masking, account creation, and CSV export.
 */

import { authenticatedFetch } from "../auth.js";
import { API_BASE } from "../analytics.js";
import { setSafeText } from "./hunter-gate.js";

export function initVault() {
  const container = document.getElementById("hunter-vault-list");
  const formContainer = document.getElementById("hunter-vault-form-container");
  const addBtn = document.getElementById("hunter-vault-add-btn");
  const exportBtn = document.getElementById("hunter-vault-export-btn");
  const statusEl = document.getElementById("hunter-vault-status");

  function setStatus(text, isError = false) {
    if (!statusEl) return;
    setSafeText(statusEl, text);
    statusEl.style.color = isError ? "var(--color-error, #f38ba8)" : "var(--color-success, #a6e3a1)";
  }

  async function loadVault() {
    if (!container) return;
    try {
      const res = await authenticatedFetch(`${API_BASE}/hunter/vault/accounts`);
      if (!res.ok) {
        setSafeText(container, "Failed to load credential vault.");
        return;
      }
      const data = await res.json();
      const accounts = Array.isArray(data) ? data : (data.accounts || data.items || []);
      renderVault(accounts);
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

  function showAddAccountForm() {
    if (!formContainer) return;
    formContainer.innerHTML = "";
    formContainer.style.display = "block";

    const card = document.createElement("div");
    card.className = "hunter-card";
    card.style.background = "rgba(0, 0, 0, 0.35)";

    const h4 = document.createElement("h4");
    h4.textContent = "Add Portal Account Credentials";
    card.appendChild(h4);

    const companyGroup = document.createElement("div");
    companyGroup.className = "hunter-form-group";
    const compLabel = document.createElement("label");
    compLabel.textContent = "Company / Portal Name";
    const compInput = document.createElement("input");
    compInput.type = "text";
    compInput.className = "hunter-input";
    compInput.placeholder = "e.g. Workday (Apple) or Greenhouse";
    companyGroup.appendChild(compLabel);
    companyGroup.appendChild(compInput);
    card.appendChild(companyGroup);

    const urlGroup = document.createElement("div");
    urlGroup.className = "hunter-form-group";
    const urlLabel = document.createElement("label");
    urlLabel.textContent = "Login URL";
    const urlInput = document.createElement("input");
    urlInput.type = "url";
    urlInput.className = "hunter-input";
    urlInput.placeholder = "https://jobs.apple.com/login";
    urlGroup.appendChild(urlLabel);
    urlGroup.appendChild(urlInput);
    card.appendChild(urlGroup);

    const emailGroup = document.createElement("div");
    emailGroup.className = "hunter-form-group";
    const emailLabel = document.createElement("label");
    emailLabel.textContent = "Login Email";
    const emailInput = document.createElement("input");
    emailInput.type = "email";
    emailInput.className = "hunter-input";
    emailInput.placeholder = "applicant@example.com";
    emailGroup.appendChild(emailLabel);
    emailGroup.appendChild(emailInput);
    card.appendChild(emailGroup);

    const passGroup = document.createElement("div");
    passGroup.className = "hunter-form-group";
    const passLabel = document.createElement("label");
    passLabel.textContent = "Portal Password";
    const passInput = document.createElement("input");
    passInput.type = "password";
    passInput.className = "hunter-input";
    passGroup.appendChild(passLabel);
    passGroup.appendChild(passInput);
    card.appendChild(passGroup);

    const actions = document.createElement("div");
    actions.style.display = "flex";
    actions.style.gap = "var(--space-sm)";

    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "hunter-btn hunter-btn-primary hunter-btn-sm";
    saveBtn.textContent = "Save Credentials";
    saveBtn.addEventListener("click", async () => {
      const company = compInput.value.trim();
      const loginUrl = urlInput.value.trim();
      const email = emailInput.value.trim();
      const pass = passInput.value;

      if (!company || !loginUrl || !email || !pass) {
        setStatus("Company name, login URL, email, and password are required.", true);
        return;
      }

      saveBtn.disabled = true;
      setStatus("Saving encrypted credentials to vault...");

      try {
        const payload = {
          company_name: company,
          login_url: loginUrl,
          login_email: email,
          password: pass,
          vendor: "other",
          origin: "user_imported",
        };
        const res = await authenticatedFetch(`${API_BASE}/hunter/vault/accounts`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (res.ok) {
          setStatus("Portal account saved securely.");
          formContainer.style.display = "none";
          await loadVault();
        } else {
          const err = await res.json().catch(() => ({}));
          setStatus(err.detail || "Failed to save account.", true);
        }
      } catch {
        setStatus("Network error saving account.", true);
      } finally {
        saveBtn.disabled = false;
      }
    });

    const cancelBtn = document.createElement("button");
    cancelBtn.type = "button";
    cancelBtn.className = "hunter-btn hunter-btn-secondary hunter-btn-sm";
    cancelBtn.textContent = "Cancel";
    cancelBtn.addEventListener("click", () => {
      formContainer.style.display = "none";
    });

    actions.appendChild(saveBtn);
    actions.appendChild(cancelBtn);
    card.appendChild(actions);

    formContainer.appendChild(card);
  }

  if (addBtn) {
    addBtn.addEventListener("click", showAddAccountForm);
  }

  if (exportBtn) {
    exportBtn.addEventListener("click", async () => {
      const steppedUp = await promptStepUp();
      if (!steppedUp) {
        setStatus("Step-up authentication required for export.", true);
        return;
      }
      setStatus("Exporting vault accounts...");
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
          setStatus("Vault CSV exported successfully.");
        } else {
          setStatus("Export failed.", true);
        }
      } catch {
        setStatus("Network error exporting vault.", true);
      }
    });
  }

  function renderVault(accounts) {
    if (!container) return;
    container.innerHTML = "";

    if (!accounts || accounts.length === 0) {
      const empty = document.createElement("p");
      empty.className = "text-secondary";
      empty.textContent = "No stored portal accounts yet. Add accounts manually or let Hunter capture them during application runs.";
      container.appendChild(empty);
      return;
    }

    const grid = document.createElement("div");
    grid.className = "hunter-vault-grid";

    accounts.forEach((acc) => {
      const card = document.createElement("div");
      card.className = "hunter-vault-card";

      const title = document.createElement("h4");
      setSafeText(title, acc.company_name || acc.portal_name || acc.portal_domain || "Portal Account");

      const userRow = document.createElement("p");
      userRow.className = "text-secondary text-sm";
      setSafeText(userRow, `Login: ${acc.login_email || acc.username || "N/A"}`);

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
          setStatus("Step-up authentication required to reveal password.", true);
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
            setStatus("Failed to reveal secret.", true);
            revealBtn.disabled = false;
          }
        } catch {
          setStatus("Error connecting to server.", true);
          revealBtn.disabled = false;
        }
      });

      secretRow.appendChild(maskedVal);
      secretRow.appendChild(revealBtn);

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "hunter-btn hunter-btn-secondary hunter-btn-sm";
      delBtn.style.color = "var(--color-error, #f38ba8)";
      delBtn.textContent = "Delete";
      delBtn.addEventListener("click", async () => {
        if (!confirm(`Delete credentials for ${acc.company_name || acc.portal_name || 'this portal'}?`)) return;
        delBtn.disabled = true;
        try {
          const res = await authenticatedFetch(`${API_BASE}/hunter/vault/accounts/${acc.id}`, {
            method: "DELETE",
          });
          if (res.ok) {
            setStatus("Account removed from vault.");
            await loadVault();
          } else {
            setStatus("Failed to delete account.", true);
          }
        } catch {
          setStatus("Error deleting account.", true);
        } finally {
          delBtn.disabled = false;
        }
      });

      const footer = document.createElement("div");
      footer.style.display = "flex";
      footer.style.justifyContent = "flex-end";
      footer.style.marginTop = "auto";
      footer.style.paddingTop = "8px";
      footer.appendChild(delBtn);

      card.appendChild(title);
      card.appendChild(userRow);
      card.appendChild(secretRow);
      card.appendChild(footer);
      grid.appendChild(card);
    });

    container.appendChild(grid);
  }

  return { loadVault, promptStepUp };
}
