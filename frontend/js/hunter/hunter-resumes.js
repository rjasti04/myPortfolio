/**
 * Hunter Resumes Component (R27).
 *
 * Master resume upload (PDF/DOCX <= 900 KB), listing, activation,
 * deletion, and metadata display.
 */

import { authenticatedFetch } from "../auth.js";
import { API_BASE } from "../analytics.js";
import { setSafeText } from "./hunter-gate.js";

export function initResumes() {
  const container = document.getElementById("hunter-resumes-list");
  const fileInput = document.getElementById("hunter-resume-file-input");
  const uploadBtn = document.getElementById("hunter-resume-upload-btn");
  const statusMsg = document.getElementById("hunter-resume-upload-status");

  function setStatus(text, isError = false) {
    if (!statusMsg) return;
    statusMsg.textContent = text;
    statusMsg.style.color = isError ? "var(--color-error, #f38ba8)" : "var(--color-success, #a6e3a1)";
  }

  async function handleFileUpload(file) {
    if (!file) return;

    const lowerName = (file.name || "").toLowerCase();
    if (!lowerName.endsWith(".pdf") && !lowerName.endsWith(".docx")) {
      setStatus("Unsupported file type. Please upload a PDF or DOCX resume.", true);
      return;
    }

    // 900 KB cap per R8 (921,600 bytes)
    const MAX_BYTES = 900 * 1024;
    if (file.size > MAX_BYTES) {
      setStatus("File exceeds maximum allowed size of 900 KB.", true);
      return;
    }

    const formData = new FormData();
    formData.append("file", file);
    formData.append("activate", "true");

    setStatus("Uploading and analyzing master resume...");
    if (uploadBtn) uploadBtn.disabled = true;

    try {
      const res = await authenticatedFetch(`${API_BASE}/hunter/documents`, {
        method: "POST",
        body: formData,
      });

      if (res.ok) {
        setStatus("Master resume uploaded successfully.");
        await loadResumes();
      } else {
        const errorData = await res.json().catch(() => ({}));
        setStatus(errorData.detail || "Upload failed. Please try again.", true);
      }
    } catch {
      setStatus("Network error uploading master resume.", true);
    } finally {
      if (uploadBtn) uploadBtn.disabled = false;
      if (fileInput) fileInput.value = "";
    }
  }

  if (uploadBtn && fileInput) {
    uploadBtn.addEventListener("click", () => {
      fileInput.click();
    });

    fileInput.addEventListener("change", async () => {
      if (fileInput.files && fileInput.files[0]) {
        await handleFileUpload(fileInput.files[0]);
      }
    });
  }

  async function loadResumes() {
    if (!container) return;
    try {
      const res = await authenticatedFetch(`${API_BASE}/hunter/documents`);
      if (!res.ok) {
        setSafeText(container, "Failed to load master resumes.");
        return;
      }
      const data = await res.json();
      const resumes = Array.isArray(data) ? data : (data.resumes || data.items || []);
      renderResumes(resumes);
    } catch {
      setSafeText(container, "Error connecting to server.");
    }
  }

  function renderResumes(resumes) {
    if (!container) return;
    container.innerHTML = "";

    if (!resumes || resumes.length === 0) {
      const empty = document.createElement("div");
      empty.className = "hunter-empty-state";

      const emptyText = document.createElement("p");
      emptyText.className = "text-secondary";
      emptyText.textContent = "No master resumes uploaded yet. Upload a PDF or DOCX resume (≤ 900 KB) to begin.";
      empty.appendChild(emptyText);

      const emptyUploadBtn = document.createElement("button");
      emptyUploadBtn.type = "button";
      emptyUploadBtn.className = "hunter-btn hunter-btn-primary hunter-btn-sm";
      emptyUploadBtn.textContent = "Choose Resume File";
      emptyUploadBtn.addEventListener("click", () => {
        if (fileInput) {
          fileInput.click();
        }
      });
      empty.appendChild(emptyUploadBtn);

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
      setSafeText(title, r.label || r.filename || r.name || r.title || "Master Resume");
      header.appendChild(title);

      const isActive = Boolean(r.is_active || r.active_since);
      if (isActive) {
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
              setStatus("Failed to activate resume", true);
            }
          } catch {
            setStatus("Network error activating resume", true);
          } finally {
            activateBtn.disabled = false;
          }
        });
        header.appendChild(activateBtn);
      }

      card.appendChild(header);

      const meta = document.createElement("p");
      meta.className = "text-secondary text-sm";
      const dateVal = r.updated_at || r.created_at;
      setSafeText(meta, `Updated: ${dateVal ? new Date(dateVal).toLocaleDateString() : "Recently"}`);
      card.appendChild(meta);

      const footer = document.createElement("div");
      footer.style.display = "flex";
      footer.style.justifyContent = "space-between";
      footer.style.alignItems = "center";
      footer.style.marginTop = "auto";
      footer.style.paddingTop = "8px";

      const delBtn = document.createElement("button");
      delBtn.type = "button";
      delBtn.className = "hunter-btn hunter-btn-secondary hunter-btn-sm";
      delBtn.style.color = "var(--color-error, #f38ba8)";
      delBtn.textContent = "Delete";
      delBtn.addEventListener("click", async () => {
        if (!confirm(`Delete resume "${r.label || r.filename || 'this resume'}"?`)) return;
        delBtn.disabled = true;
        try {
          const res = await authenticatedFetch(`${API_BASE}/hunter/documents/${r.id}`, {
            method: "DELETE",
          });
          if (res.ok) {
            setStatus("Resume deleted.");
            await loadResumes();
          } else {
            const err = await res.json().catch(() => ({ detail: "Failed to delete" }));
            setStatus(err.detail || "Cannot delete locked or referenced resume.", true);
          }
        } catch {
          setStatus("Error deleting resume.", true);
        } finally {
          delBtn.disabled = false;
        }
      });
      footer.appendChild(delBtn);

      card.appendChild(footer);
      list.appendChild(card);
    });

    container.appendChild(list);
  }

  return { loadResumes, handleFileUpload };
}
