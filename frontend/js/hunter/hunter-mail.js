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

  async function loadMail() {
    if (!container) return;
    try {
      const [mailRes, suggRes] = await Promise.all([
        authenticatedFetch(`${API_BASE}/hunter/mail`),
        authenticatedFetch(`${API_BASE}/hunter/suggestions`),
      ]);

      const mailData = mailRes.ok ? await mailRes.json() : null;
      const suggData = suggRes.ok ? await suggRes.json() : null;

      renderMail(mailData, suggData?.suggestions || suggData?.items || []);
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

    if (mail && mail.connected) {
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
          if (res.ok) await loadMail();
        } catch {
          alert("Error disconnecting mailbox.");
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
            if (data.authorization_url) {
              window.location.href = data.authorization_url;
            }
          } else {
            alert("Failed to start Google OAuth flow.");
          }
        } catch {
          alert("Error starting OAuth flow.");
        }
      });

      // Forward setup
      const forwardBtn = document.createElement("button");
      forwardBtn.type = "button";
      forwardBtn.className = "hunter-btn hunter-btn-secondary";
      forwardBtn.textContent = "Generate Inbound Forward Address";
      forwardBtn.addEventListener("click", async () => {
        try {
          const res = await authenticatedFetch(`${API_BASE}/hunter/mail/forward`, { method: "POST" });
          if (res.ok) {
            const data = await res.json();
            alert(`Your dedicated inbound address: ${data.inbound_address}`);
            await loadMail();
          } else {
            alert("Failed to generate forward address.");
          }
        } catch {
          alert("Error setting up forward address.");
        }
      });

      flows.appendChild(gmailBtn);
      flows.appendChild(forwardBtn);
      connSection.appendChild(flows);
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
            if (res.ok) await loadMail();
            else alert("Failed to approve suggestion.");
          } catch {
            alert("Network error.");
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
            if (res.ok) await loadMail();
            else alert("Failed to decline suggestion.");
          } catch {
            alert("Network error.");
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
