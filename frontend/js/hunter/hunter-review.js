/**
 * Hunter Review Card Component (R27).
 *
 * Approval card, resume diff, unverified flags (tick to approve),
 * answers with source badges, special answers masked until clicked.
 */

import { authenticatedFetch } from "../auth.js";
import { API_BASE } from "../analytics.js";
import { setSafeText } from "./hunter-gate.js";

export function initReview({ onApproved }) {
  const container = document.getElementById("hunter-review-container");

  async function loadReview(applicationId) {
    if (!container) return;
    container.innerHTML = "";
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
    setSafeText(title, app.posting_title || "Application Package");
    const meta = document.createElement("p");
    meta.className = "text-secondary";
    setSafeText(meta, `${app.posting_company || "Company"} • Fit Score: ${app.fit_score ?? "N/A"}`);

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

        if (a.is_special || a.special_category) {
          // Special category masked until clicked (R27)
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

    const approveBtn = document.createElement("button");
    approveBtn.type = "button";
    approveBtn.className = "hunter-btn hunter-btn-primary";
    approveBtn.textContent = "Approve for Queue";
    approveBtn.addEventListener("click", async () => {
      // Check if all unverified claims are checked
      const unchecked = claimCheckboxes.filter((cb) => !cb.checked);
      if (unchecked.length > 0) {
        alert("Please review and tick all unverified claims before approving.");
        return;
      }

      approveBtn.disabled = true;
      try {
        const res = await authenticatedFetch(`${API_BASE}/hunter/applications/${app.id}/approve`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ verified_claims: claimCheckboxes.map((cb) => cb.dataset.claim) }),
        });
        if (res.ok) {
          if (typeof onApproved === "function") {
            onApproved(app.id);
          }
        } else {
          const err = await res.json().catch(() => ({ detail: "Failed to approve" }));
          alert(err.detail || "Approval failed.");
        }
      } catch {
        alert("Network error approving application.");
      } finally {
        approveBtn.disabled = false;
      }
    });

    actions.appendChild(approveBtn);
    card.appendChild(actions);

    container.appendChild(card);
  }

  return { loadReview };
}
