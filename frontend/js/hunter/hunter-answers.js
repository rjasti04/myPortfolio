/**
 * Hunter Answer Bank Component (R27).
 *
 * Region-filtered catalog wizard, answers with source badges,
 * special answers masked until clicked, and answer editing.
 */

import { authenticatedFetch } from "../auth.js";
import { API_BASE } from "../analytics.js";
import { setSafeText } from "./hunter-gate.js";

export function initAnswers() {
  const container = document.getElementById("hunter-answers-list");
  const formContainer = document.getElementById("hunter-answer-form-container");
  const addBtn = document.getElementById("hunter-answer-add-btn");
  const catalogBtn = document.getElementById("hunter-catalog-sync-btn");
  const statusEl = document.getElementById("hunter-answers-status");

  function setStatus(text, isError = false) {
    if (!statusEl) return;
    setSafeText(statusEl, text);
    statusEl.style.color = isError ? "var(--color-error, #f38ba8)" : "var(--color-success, #a6e3a1)";
  }

  async function loadAnswers() {
    if (!container) return;
    try {
      const res = await authenticatedFetch(`${API_BASE}/hunter/answers`);
      if (!res.ok) {
        setSafeText(container, "Failed to load answers.");
        return;
      }
      const data = await res.json();
      const answers = Array.isArray(data) ? data : (data.answers || data.items || []);
      renderAnswers(answers);
    } catch {
      setSafeText(container, "Error connecting to server.");
    }
  }

  function showAnswerForm(initialKey = "", initialText = "", initialVal = "", isSpecial = false) {
    if (!formContainer) return;
    formContainer.innerHTML = "";
    formContainer.style.display = "block";

    const card = document.createElement("div");
    card.className = "hunter-card";
    card.style.background = "rgba(0, 0, 0, 0.35)";

    const h4 = document.createElement("h4");
    h4.textContent = initialKey ? `Edit Answer: ${initialKey}` : "Add New Stored Answer";
    card.appendChild(h4);

    const keyGroup = document.createElement("div");
    keyGroup.className = "hunter-form-group";
    const keyLabel = document.createElement("label");
    keyLabel.textContent = "Question Key (Identifier)";
    const keyInput = document.createElement("input");
    keyInput.type = "text";
    keyInput.className = "hunter-input";
    keyInput.placeholder = "e.g. work_authorization_us";
    keyInput.value = initialKey;
    if (initialKey) keyInput.disabled = true;
    keyGroup.appendChild(keyLabel);
    keyGroup.appendChild(keyInput);
    card.appendChild(keyGroup);

    const textGroup = document.createElement("div");
    textGroup.className = "hunter-form-group";
    const textLabel = document.createElement("label");
    textLabel.textContent = "Question Text";
    const textInput = document.createElement("input");
    textInput.type = "text";
    textInput.className = "hunter-input";
    textInput.placeholder = "e.g. Are you legally authorized to work in the US?";
    textInput.value = initialText;
    textGroup.appendChild(textLabel);
    textGroup.appendChild(textInput);
    card.appendChild(textGroup);

    const valGroup = document.createElement("div");
    valGroup.className = "hunter-form-group";
    const valLabel = document.createElement("label");
    valLabel.textContent = "Your Answer Value";
    const valInput = document.createElement("input");
    valInput.type = "text";
    valInput.className = "hunter-input";
    valInput.placeholder = "e.g. Yes";
    valInput.value = initialVal;
    valGroup.appendChild(valLabel);
    valGroup.appendChild(valInput);
    card.appendChild(valGroup);

    const specialGroup = document.createElement("label");
    specialGroup.className = "hunter-claim-item";
    specialGroup.style.marginBottom = "var(--space-md)";
    const specialCb = document.createElement("input");
    specialCb.type = "checkbox";
    specialCb.checked = isSpecial;
    const specialSpan = document.createElement("span");
    specialSpan.textContent = "Sensitive / Special Category (Mask in UI until explicitly clicked)";
    specialGroup.appendChild(specialCb);
    specialGroup.appendChild(specialSpan);
    card.appendChild(specialGroup);

    const actions = document.createElement("div");
    actions.style.display = "flex";
    actions.style.gap = "var(--space-sm)";

    const saveBtn = document.createElement("button");
    saveBtn.type = "button";
    saveBtn.className = "hunter-btn hunter-btn-primary hunter-btn-sm";
    saveBtn.textContent = "Save Answer";
    saveBtn.addEventListener("click", async () => {
      const qKey = keyInput.value.trim();
      const qVal = valInput.value.trim();
      if (!qKey || !qVal) {
        setStatus("Question key and answer value are required.", true);
        return;
      }
      saveBtn.disabled = true;
      setStatus("Saving answer...");
      try {
        const payload = {
          scope: "global",
          answer_mode: "saved",
          sensitivity: specialCb.checked ? "special" : "normal",
          value: qVal,
          question_text: textInput.value.trim() || qKey,
        };
        const res = await authenticatedFetch(`${API_BASE}/hunter/answers/${encodeURIComponent(qKey)}`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(payload),
        });
        if (res.ok) {
          setStatus("Answer saved to bank.");
          formContainer.style.display = "none";
          await loadAnswers();
        } else {
          setStatus("Failed to save answer.", true);
        }
      } catch {
        setStatus("Network error saving answer.", true);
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
    addBtn.addEventListener("click", () => {
      showAnswerForm();
    });
  }

  if (catalogBtn) {
    catalogBtn.addEventListener("click", async () => {
      setStatus("Loading standard question catalog...");
      catalogBtn.disabled = true;
      try {
        const res = await authenticatedFetch(`${API_BASE}/hunter/catalog`);
        if (res.ok) {
          const catalog = await res.json();
          renderCatalog(Array.isArray(catalog) ? catalog : []);
          setStatus(`Loaded ${catalog.length || 0} catalog questions. Click any question to set your answer.`);
        } else {
          setStatus("Failed to load catalog.", true);
        }
      } catch {
        setStatus("Error loading catalog.", true);
      } finally {
        catalogBtn.disabled = false;
      }
    });
  }

  function renderCatalog(catalogItems) {
    if (!container) return;
    container.innerHTML = "";

    const card = document.createElement("div");
    card.className = "hunter-answers-table";

    const h4 = document.createElement("h4");
    h4.textContent = "Standard Question Catalog";
    card.appendChild(h4);

    catalogItems.forEach((q) => {
      const row = document.createElement("div");
      row.className = "hunter-answer-row";
      row.style.cursor = "pointer";

      const labelCol = document.createElement("div");
      labelCol.className = "hunter-answer-label";
      setSafeText(labelCol, q.question_text || q.key);

      const actionBtn = document.createElement("button");
      actionBtn.type = "button";
      actionBtn.className = "hunter-btn hunter-btn-secondary hunter-btn-sm";
      actionBtn.textContent = "Set Answer";
      actionBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        showAnswerForm(q.key, q.question_text, "", q.sensitivity === "special");
      });

      row.appendChild(labelCol);
      row.appendChild(actionBtn);
      row.addEventListener("click", () => {
        showAnswerForm(q.key, q.question_text, "", q.sensitivity === "special");
      });

      card.appendChild(row);
    });

    container.appendChild(card);
  }

  function renderAnswers(answers) {
    if (!container) return;
    container.innerHTML = "";

    if (!answers || answers.length === 0) {
      const empty = document.createElement("p");
      empty.className = "text-secondary";
      empty.textContent = "No stored answers yet. Click 'Load Catalog' or 'Add Custom Answer' to populate your answer bank.";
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
      setSafeText(labelCol, ans.question_text || ans.question_label || ans.question_key || ans.key);

      const isSpecial = Boolean(ans.sensitivity === "special" || ans.masked || ans.is_special || ans.special_category);
      if (isSpecial) {
        const sensitiveBadge = document.createElement("span");
        sensitiveBadge.className = "hunter-badge hunter-badge-warning";
        sensitiveBadge.textContent = "Special";
        labelCol.appendChild(sensitiveBadge);
      }

      const valCol = document.createElement("div");
      valCol.className = "hunter-answer-value";

      if (isSpecial) {
        const masked = document.createElement("span");
        masked.className = "hunter-masked-val";
        masked.textContent = "••••••••";

        const revealBtn = document.createElement("button");
        revealBtn.type = "button";
        revealBtn.className = "hunter-btn hunter-btn-secondary hunter-btn-sm";
        revealBtn.textContent = "Reveal";
        revealBtn.addEventListener("click", () => {
          setSafeText(masked, String(ans.value ?? "Not specified"));
          revealBtn.style.display = "none";
        });

        valCol.appendChild(masked);
        valCol.appendChild(revealBtn);
      } else {
        const textSpan = document.createElement("span");
        setSafeText(textSpan, String(ans.value ?? ""));
        valCol.appendChild(textSpan);
      }

      const editBtn = document.createElement("button");
      editBtn.type = "button";
      editBtn.className = "hunter-btn hunter-btn-secondary hunter-btn-sm";
      editBtn.textContent = "Edit";
      editBtn.addEventListener("click", () => {
        showAnswerForm(
          ans.question_key || ans.key,
          ans.question_text || ans.question_label || ans.key,
          ans.value != null ? String(ans.value) : "",
          isSpecial
        );
      });
      valCol.appendChild(editBtn);

      row.appendChild(labelCol);
      row.appendChild(valCol);
      table.appendChild(row);
    });

    container.appendChild(table);
  }

  return { loadAnswers, showAnswerForm };
}
