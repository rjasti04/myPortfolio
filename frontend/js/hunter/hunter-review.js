/**
 * Hunter Review Card Component (R27).
 *
 * Approval card, resume diff, unverified flags (tick to approve),
 * answers with source badges, special answers masked until clicked,
 * and review queue navigation.
 */

import { authenticatedFetch } from "../auth.js";
import { API_BASE } from "../analytics.js";
import { setSafeText } from "./hunter-gate.js";

export function initReview({ onApproved } = {}) {
  const container = document.getElementById("hunter-review-container");
  const navContainer = document.getElementById("hunter-review-nav");
  const statusEl = document.getElementById("hunter-review-status");

  function setStatus(text, isError = false) {
    if (!statusEl) return;
    statusEl.textContent = text;
    statusEl.style.color = isError ? "var(--color-error, #f38ba8)" : "var(--color-success, #a6e3a1)";
  }

  async function loadReviewQueue() {
    if (!navContainer) return;
    navContainer.innerHTML = "";
    try {
      const res = await authenticatedFetch(`${API_BASE}/hunter/applications?status_filter=needs_review`);
      if (!res.ok) return;
      const data = await res.json();
      const apps = Array.isArray(data) ? data : (data.applications || data.items || []);
      if (apps.length === 0) {
        if (!container.querySelector(".hunter-review-card")) {
          container.innerHTML = "";
          const p = document.createElement("p");
          p.className = "text-secondary";
          p.textContent = "No applications currently awaiting review. You're all caught up!";
          container.appendChild(p);
        }
        return;
      }

      const select = document.createElement("select");
      select.className = "hunter-review-select";
      select.setAttribute("aria-label", "Select application to review");

      apps.forEach((a) => {
        const opt = document.createElement("option");
        opt.value = a.id;
        const posting = a.posting || {};
        opt.textContent = `${posting.title || a.posting_title || "Role"} @ ${posting.company || a.posting_company || "Company"}`;
        select.appendChild(opt);
      });

      select.addEventListener("change", () => {
        loadReview(select.value);
      });

      navContainer.appendChild(select);
      if (!container.querySelector(".hunter-review-card")) {
        loadReview(apps[0].id);
      }
    } catch {
      // Ignored in queue background load
    }
  }

  async function loadReview(applicationId) {
    if (!container) return;
    if (!applicationId) {
      await loadReviewQueue();
      return;
    }

    container.innerHTML = "";
    setStatus("");
    const loading = document.createElement("p");
    loading.className = "text-secondary";
    loading.textContent = "Loading application review package...";
    container.appendChild(loading);

    try {
      const res = await authenticatedFetch(`${API_BASE}/hunter/applications/${applicationId}`);

      if (!res.ok) {
        setSafeText(container, "Failed to load application details.");
        return;
      }

      const appData = await res.json();
      const diffData = appData.tailored_resume || null;
      const answersData = { answers: appData.answers_plan?.answers || [] };

      renderReviewCard(appData, diffData, answersData);
    } catch {
      setSafeText(container, "Error loading review package.");
    }
  }

  function renderReviewCard(app, diff, answers) {
    if (!container) return;
    container.innerHTML = "";

    const card = document.createElement("div");
    card.className = "hunter-review-card";

    // Header info
    const header = document.createElement("div");
    header.className = "hunter-review-header";

    const title = document.createElement("h3");
    const posting = app.posting || {};
    setSafeText(title, app.posting_title || posting.title || "Application Package");
    const meta = document.createElement("p");
    meta.className = "text-secondary";
    setSafeText(meta, `${app.posting_company || posting.company || "Company"} • Fit Score: ${app.fit_score ?? "N/A"}`);

    header.appendChild(title);
    header.appendChild(meta);
    card.appendChild(header);

    // Resume Diff Section
    const diffSection = document.createElement("div");
    diffSection.className = "hunter-review-section";
    const diffHeading = document.createElement("h4");
    diffHeading.textContent = "Tailored Resume Changes";
    diffSection.appendChild(diffHeading);

    if (diff && (diff.additions || diff.modifications || diff.diff_text)) {
      const diffPre = document.createElement("pre");
      diffPre.className = "hunter-diff-view";
      setSafeText(diffPre, diff.diff_text || JSON.stringify(diff.modifications, null, 2));
      diffSection.appendChild(diffPre);
    } else {
      const noDiff = document.createElement("p");
      noDiff.className = "text-secondary";
      noDiff.textContent = "No bullet modifications. Master resume used directly.";
      diffSection.appendChild(noDiff);
    }
    card.appendChild(diffSection);

    // Unverified claims section (R27: tick to approve)
    const claimsSection = document.createElement("div");
    claimsSection.className = "hunter-review-section";
    const claimsHeading = document.createElement("h4");
    claimsHeading.textContent = "Unverified Claims Verification";
    claimsSection.appendChild(claimsHeading);

    const unverifiedClaims = app.unverified_claims || diff?.unverified_claims || [];
    const claimCheckboxes = [];

    if (unverifiedClaims.length > 0) {
      const claimsList = document.createElement("div");
      claimsList.className = "hunter-claims-list";

      unverifiedClaims.forEach((claim, idx) => {
        const item = document.createElement("label");
        item.className = "hunter-claim-item";

        const cb = document.createElement("input");
        cb.type = "checkbox";
        cb.id = `claim-check-${idx}`;
        cb.dataset.claim = typeof claim === "string" ? claim : claim.text;
        claimCheckboxes.push(cb);

        const labelSpan = document.createElement("span");
        setSafeText(labelSpan, typeof claim === "string" ? claim : claim.text);

        item.appendChild(cb);
        item.appendChild(labelSpan);
        claimsList.appendChild(item);
      });
      claimsSection.appendChild(claimsList);
    } else {
      const allVerified = document.createElement("p");
      allVerified.className = "text-secondary";
      allVerified.textContent = "All tailored claims are grounded in your verified experience.";
      claimsSection.appendChild(allVerified);
    }
    card.appendChild(claimsSection);

    // Answers section with source badges and masked special answers
    const answersSection = document.createElement("div");
    answersSection.className = "hunter-review-section";
    const answersHeading = document.createElement("h4");
    answersHeading.textContent = "Application Form Answers";
    answersSection.appendChild(answersHeading);

    const answerList = answers?.answers || answers?.items || [];
    if (answerList.length > 0) {
      const dl = document.createElement("div");
      dl.className = "hunter-answers-grid";

      answerList.forEach((a) => {
        const row = document.createElement("div");
        row.className = "hunter-answer-row";

        const label = document.createElement("div");
        label.className = "hunter-answer-label";
        setSafeText(label, a.question_label || a.key);

        const sourceBadge = document.createElement("span");
        sourceBadge.className = `hunter-badge hunter-badge-${a.source || "inferred"}`;
        setSafeText(sourceBadge, a.source || "inferred");
        label.appendChild(sourceBadge);

        const val = document.createElement("div");
        val.className = "hunter-answer-value";

        if (a.is_special || a.special_category || a.sensitivity === "special") {
          const maskedSpan = document.createElement("span");
          maskedSpan.className = "hunter-masked-val";
          maskedSpan.textContent = "••••••••";

          const revealBtn = document.createElement("button");
          revealBtn.type = "button";
          revealBtn.className = "hunter-btn hunter-btn-sm hunter-btn-secondary";
          revealBtn.textContent = "Reveal";
          revealBtn.addEventListener("click", () => {
            setSafeText(maskedSpan, a.value || "Not specified");
            revealBtn.style.display = "none";
          });

          val.appendChild(maskedSpan);
          val.appendChild(revealBtn);
        } else {
          setSafeText(val, a.value || "(empty)");
        }

        row.appendChild(label);
        row.appendChild(val);
        dl.appendChild(row);
      });
      answersSection.appendChild(dl);
    } else {
      const noAnswers = document.createElement("p");
      noAnswers.className = "text-secondary";
      noAnswers.textContent = "No custom questions required for this application.";
      answersSection.appendChild(noAnswers);
    }
    card.appendChild(answersSection);

    // Approval action bar
    const actions = document.createElement("div");
    actions.className = "hunter-review-actions";
    actions.style.display = "flex";
    actions.style.gap = "var(--space-sm)";
    actions.style.marginTop = "var(--space-md)";

    const approveBtn = document.createElement("button");
    approveBtn.type = "button";
    approveBtn.className = "hunter-btn hunter-btn-primary";
    approveBtn.textContent = "Approve for Queue";
    approveBtn.addEventListener("click", async () => {
      const unchecked = claimCheckboxes.filter((cb) => !cb.checked);
      if (unchecked.length > 0) {
        setStatus("Please review and tick all unverified claims before approving.", true);
        return;
      }

      approveBtn.disabled = true;
      setStatus("Submitting approval...");

      const payload = {
        package_sha256: app.package_sha256 || "0000000000000000000000000000000000000000000000000000000000000000",
        accepted_claims: claimCheckboxes.map((cb) => cb.dataset.claim),
      };

      try {
        const res = await authenticatedFetch(`${API_BASE}/hunter/applications/${app.id}/approve`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (res.ok) {
          setStatus("Application approved and queued for submission.");
          if (typeof onApproved === "function") {
            onApproved(app.id);
          }
        } else {
          const err = await res.json().catch(() => ({ detail: "Failed to approve" }));
          setStatus(err.detail || "Approval failed.", true);
        }
      } catch {
        setStatus("Network error approving application.", true);
      } finally {
        approveBtn.disabled = false;
      }
    });

    const skipBtn = document.createElement("button");
    skipBtn.type = "button";
    skipBtn.className = "hunter-btn hunter-btn-secondary";
    skipBtn.textContent = "Skip Application";
    skipBtn.addEventListener("click", async () => {
      skipBtn.disabled = true;
      try {
        const res = await authenticatedFetch(`${API_BASE}/hunter/applications/${app.id}/skip`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ reason: "Skipped in review" }),
        });
        if (res.ok) {
          setStatus("Application skipped.");
          await loadReviewQueue();
        }
      } finally {
        skipBtn.disabled = false;
      }
    });

    actions.appendChild(approveBtn);
    actions.appendChild(skipBtn);
    card.appendChild(actions);

    container.appendChild(card);
  }

  return { loadReview, loadReviewQueue };
}
