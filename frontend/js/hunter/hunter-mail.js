/**
 * Hunter Mail & Status Suggestions Component (R27).
 *
 * Mail connection flows (Google OAuth start, IMAP configuration, inbound forward),
 * and status suggestions inbox (approve / decline).
 */

import { authenticatedFetch } from "../auth.js";
import { API_BASE } from "../analytics.js";
import { setSafeText } from "./hunter-gate.js";

export function initMail() {
  const container = document.getElementById("hunter-mail-status");
  const statusEl = document.getElementById("hunter-mail-status-msg");

  function setStatus(text, isError = false) {
    if (!statusEl) return;
    setSafeText(statusEl, text);
    statusEl.style.color = isError ? "var(--color-error, #f38ba8)" : "var(--color-success, #a6e3a1)";
  }

  async function loadMail() {
    if (!container) return;
    try {
      const [mailRes, suggRes] = await Promise.all([
        authenticatedFetch(`${API_BASE}/hunter/mail`),
        authenticatedFetch(`${API_BASE}/hunter/suggestions`),
      ]);

      const mailData = mailRes.ok ? await mailRes.json() : null;
      const suggData = suggRes.ok ? await suggRes.json() : null;

      const suggestions = Array.isArray(suggData) ? suggData : (suggData?.suggestions || suggData?.items || []);
      renderMail(mailData, suggestions);
    } catch {
      setSafeText(container, "Error loading mail configuration.");
    }
  }

  function renderMail(mail, suggestions) {
    if (!container) return;
    container.innerHTML = "";

    // 1. Connection Card
    const connSection = document.createElement("div");
    connSection.className = "hunter-mail-connection-section";

    const title = document.createElement("h4");
    title.textContent = "Mailbox Ingest Integration";
    connSection.appendChild(title);

    if (mail && (mail.connected || mail.state === "connected")) {
      const statusP = document.createElement("p");
      statusP.className = "text-secondary";
      setSafeText(statusP, `Connected via ${mail.provider || "email"} (${mail.account_email || mail.address || ""})`);
      connSection.appendChild(statusP);

      const disconnectBtn = document.createElement("button");
      disconnectBtn.type = "button";
      disconnectBtn.className = "hunter-btn hunter-btn-secondary hunter-btn-sm";
      disconnectBtn.textContent = "Disconnect Mailbox";
      disconnectBtn.addEventListener("click", async () => {
        if (!confirm("Are you sure you want to disconnect mailbox sync?")) return;
        try {
          const res = await authenticatedFetch(`${API_BASE}/hunter/mail`, { method: "DELETE" });
          if (res.ok) {
            setStatus("Mailbox disconnected.");
            await loadMail();
          } else {
            setStatus("Failed to disconnect mailbox.", true);
          }
        } catch {
          setStatus("Error disconnecting mailbox.", true);
        }
      });
      connSection.appendChild(disconnectBtn);
    } else {
      const flows = document.createElement("div");
      flows.className = "hunter-mail-flows";

      // Gmail OAuth
      const gmailBtn = document.createElement("button");
      gmailBtn.type = "button";
      gmailBtn.className = "hunter-btn hunter-btn-primary";
      gmailBtn.textContent = "Connect Gmail";
      gmailBtn.addEventListener("click", async () => {
        try {
          const res = await authenticatedFetch(`${API_BASE}/hunter/mail/google/start`, { method: "POST" });
          if (res.ok) {
            const data = await res.json();
            const oauthUrl = data.auth_url || data.authorization_url;
            if (oauthUrl) {
              window.location.href = oauthUrl;
            } else {
              setStatus("OAuth authorization URL not returned.", true);
            }
          } else {
            setStatus("Failed to start Google OAuth flow.", true);
          }
        } catch {
          setStatus("Error starting OAuth flow.", true);
        }
      });

      // IMAP Configuration button & toggle
      const imapBtn = document.createElement("button");
      imapBtn.type = "button";
      imapBtn.className = "hunter-btn hunter-btn-secondary";
      imapBtn.textContent = "Connect via IMAP";

      // Forward setup
      const forwardBtn = document.createElement("button");
      forwardBtn.type = "button";
      forwardBtn.className = "hunter-btn hunter-btn-secondary";
      forwardBtn.textContent = "Generate Forward Address";
      forwardBtn.addEventListener("click", async () => {
        try {
          const res = await authenticatedFetch(`${API_BASE}/hunter/mail/forward`, { method: "POST" });
          if (res.ok) {
            const data = await res.json();
            const addr = data.inbound_address || data.address;
            setStatus(`Dedicated inbound address generated: ${addr}`);
            await loadMail();
          } else {
            setStatus("Failed to generate forward address.", true);
          }
        } catch {
          setStatus("Error setting up forward address.", true);
        }
      });

      flows.appendChild(gmailBtn);
      flows.appendChild(imapBtn);
      flows.appendChild(forwardBtn);
      connSection.appendChild(flows);

      // IMAP Form container (collapsible)
      const imapForm = document.createElement("div");
      imapForm.style.display = "none";
      imapForm.style.marginTop = "var(--space-md)";
      imapForm.className = "hunter-card";
      imapForm.style.background = "rgba(0, 0, 0, 0.3)";

      imapForm.innerHTML = `
        <h5>Custom IMAP Credentials</h5>
        <div class="hunter-form-grid" style="margin-top: var(--space-sm);">
          <div class="hunter-form-group">
            <label>Email Address</label>
            <input type="email" class="hunter-input hunter-imap-addr" placeholder="you@domain.com" />
          </div>
          <div class="hunter-form-group">
            <label>IMAP Host</label>
            <input type="text" class="hunter-input hunter-imap-host" placeholder="imap.domain.com" />
          </div>
          <div class="hunter-form-group">
            <label>IMAP Port</label>
            <input type="number" class="hunter-input hunter-imap-port" value="993" />
          </div>
          <div class="hunter-form-group">
            <label>App Password</label>
            <input type="password" class="hunter-input hunter-imap-pass" placeholder="App-specific password" />
          </div>
        </div>
        <div style="display: flex; gap: var(--space-sm); margin-top: var(--space-sm);">
          <button type="button" class="hunter-btn hunter-btn-primary hunter-btn-sm hunter-imap-save">Connect IMAP</button>
          <button type="button" class="hunter-btn hunter-btn-secondary hunter-btn-sm hunter-imap-cancel">Cancel</button>
        </div>
      `;

      imapBtn.addEventListener("click", () => {
        imapForm.style.display = imapForm.style.display === "none" ? "block" : "none";
      });

      const cancelImap = imapForm.querySelector(".hunter-imap-cancel");
      if (cancelImap) {
        cancelImap.addEventListener("click", () => { imapForm.style.display = "none"; });
      }

      const saveImap = imapForm.querySelector(".hunter-imap-save");
      if (saveImap) {
        saveImap.addEventListener("click", async () => {
          const addr = imapForm.querySelector(".hunter-imap-addr").value.trim();
          const host = imapForm.querySelector(".hunter-imap-host").value.trim();
          const port = parseInt(imapForm.querySelector(".hunter-imap-port").value, 10) || 993;
          const pass = imapForm.querySelector(".hunter-imap-pass").value;

          if (!addr || !host || !pass) {
            setStatus("Email address, host, and app password are required.", true);
            return;
          }

          saveImap.disabled = true;
          setStatus("Testing and connecting IMAP mailbox...");

          try {
            const res = await authenticatedFetch(`${API_BASE}/hunter/mail/imap`, {
              method: "POST",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                address: addr,
                imap_host: host,
                imap_port: port,
                app_password: pass,
              }),
            });
            if (res.ok) {
              setStatus("IMAP mailbox connected successfully.");
              await loadMail();
            } else {
              const err = await res.json().catch(() => ({}));
              setStatus(err.detail || "Failed to connect IMAP.", true);
            }
          } catch {
            setStatus("Network error connecting IMAP.", true);
          } finally {
            saveImap.disabled = false;
          }
        });
      }

      connSection.appendChild(imapForm);
    }
    container.appendChild(connSection);

    // 2. Suggestions Inbox (R27)
    const suggSection = document.createElement("div");
    suggSection.className = "hunter-suggestions-section";

    const suggTitle = document.createElement("h4");
    suggTitle.textContent = "Status Suggestions Inbox";
    suggSection.appendChild(suggTitle);

    if (!suggestions || suggestions.length === 0) {
      const empty = document.createElement("p");
      empty.className = "text-secondary";
      empty.textContent = "No pending status suggestions from parsed emails.";
      suggSection.appendChild(empty);
    } else {
      const list = document.createElement("div");
      list.className = "hunter-suggestions-list";

      suggestions.forEach((s) => {
        const item = document.createElement("div");
        item.className = "hunter-suggestion-item";

        const textDiv = document.createElement("div");
        textDiv.className = "hunter-suggestion-text";
        const strong = document.createElement("strong");
        setSafeText(strong, `Transition to: ${s.to_state || s.suggested_status}`);
        const p = document.createElement("p");
        p.className = "text-secondary text-sm";
        setSafeText(p, `Confidence: ${Math.round((s.confidence || 0) * 100)}% • Source: ${s.source || "email"}`);
        textDiv.appendChild(strong);
        textDiv.appendChild(p);

        const actions = document.createElement("div");
        actions.className = "hunter-suggestion-actions";

        const approveBtn = document.createElement("button");
        approveBtn.type = "button";
        approveBtn.className = "hunter-btn hunter-btn-primary hunter-btn-sm";
        approveBtn.textContent = "Approve";
        approveBtn.addEventListener("click", async () => {
          approveBtn.disabled = true;
          try {
            const res = await authenticatedFetch(`${API_BASE}/hunter/suggestions/${s.id}/approve`, {
              method: "POST",
            });
            if (res.ok) {
              setStatus("Status transition applied.");
              await loadMail();
            } else {
              setStatus("Failed to approve suggestion.", true);
            }
          } catch {
            setStatus("Network error.", true);
          } finally {
            approveBtn.disabled = false;
          }
        });

        const declineBtn = document.createElement("button");
        declineBtn.type = "button";
        declineBtn.className = "hunter-btn hunter-btn-secondary hunter-btn-sm";
        declineBtn.textContent = "Decline";
        declineBtn.addEventListener("click", async () => {
          declineBtn.disabled = true;
          try {
            const res = await authenticatedFetch(`${API_BASE}/hunter/suggestions/${s.id}/decline`, {
              method: "POST",
            });
            if (res.ok) {
              setStatus("Suggestion dismissed.");
              await loadMail();
            } else {
              setStatus("Failed to decline suggestion.", true);
            }
          } catch {
            setStatus("Network error.", true);
          } finally {
            declineBtn.disabled = false;
          }
        });

        actions.appendChild(approveBtn);
        actions.appendChild(declineBtn);

        item.appendChild(textDiv);
        item.appendChild(actions);
        list.appendChild(item);
      });
      suggSection.appendChild(list);
    }

    container.appendChild(suggSection);
  }

  return { loadMail };
}
