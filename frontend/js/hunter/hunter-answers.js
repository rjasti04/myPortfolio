/**
 * Hunter Answer Bank Component (R27).
 *
 * Region-filtered catalog wizard, answers with source badges,
 * and special answers masked until clicked.
 */

import { authenticatedFetch } from "../auth.js";
import { API_BASE } from "../analytics.js";
import { setSafeText } from "./hunter-gate.js";

export function initAnswers() {
  const container = document.getElementById("hunter-answers-list");

  async function loadAnswers() {
    if (!container) return;
    try {
      const res = await authenticatedFetch(`${API_BASE}/hunter/answers`);
      if (!res.ok) {
        setSafeText(container, "Failed to load answers.");
        return;
      }
      const data = await res.json();
      renderAnswers(data.answers || data.items || []);
    } catch {
      setSafeText(container, "Error connecting to server.");
    }
  }

  function renderAnswers(answers) {
    if (!container) return;
    container.innerHTML = "";

    if (!answers || answers.length === 0) {
      const empty = document.createElement("p");
      empty.className = "text-secondary";
      empty.textContent = "No stored answers. Populate your catalog answers to speed up applications.";
      container.appendChild(empty);
      return;
    }

    const table = document.createElement("div");
    table.className = "hunter-answers-table";

    answers.forEach((ans) => {
      const row = document.createElement("div");
      row.className = "hunter-answer-row";

      const labelCol = document.createElement("div");
      labelCol.className = "hunter-answer-label";
      setSafeText(labelCol, ans.question_label || ans.key);

      const valCol = document.createElement("div");
      valCol.className = "hunter-answer-value";

      if (ans.is_special || ans.special_category) {
        const masked = document.createElement("span");
        masked.className = "hunter-masked-val";
        masked.textContent = "••••••••";

        const revealBtn = document.createElement("button");
        revealBtn.type = "button";
        revealBtn.className = "hunter-btn hunter-btn-secondary hunter-btn-sm";
        revealBtn.textContent = "Reveal";
        revealBtn.addEventListener("click", () => {
          setSafeText(masked, ans.value || "Not specified");
          revealBtn.style.display = "none";
        });

        valCol.appendChild(masked);
        valCol.appendChild(revealBtn);
      } else {
        setSafeText(valCol, ans.value || "");
      }

      row.appendChild(labelCol);
      row.appendChild(valCol);
      table.appendChild(row);
    });

    container.appendChild(table);
  }

  return { loadAnswers };
}
