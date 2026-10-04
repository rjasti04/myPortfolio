/**
 * Hunter Metrics & Analytics Dashboard (R25, R27).
 *
 * Funnel analytics and application metrics rendered with pure DOM bars
 * matching the activity-charts.js idiom.
 */

import { authenticatedFetch } from "../auth.js";
import { API_BASE } from "../analytics.js";
import { setSafeText } from "./hunter-gate.js";

export function initDashboard() {
  const container = document.getElementById("hunter-metrics-container");

  async function loadMetrics() {
    if (!container) return;
    try {
      const res = await authenticatedFetch(`${API_BASE}/hunter/metrics`);
      if (!res.ok) {
        setSafeText(container, "Failed to load metrics.");
        return;
      }
      const data = await res.json();
      renderMetrics(data);
    } catch {
      setSafeText(container, "Error connecting to server.");
    }
  }

  function renderMetrics(metrics) {
    if (!container) return;
    container.innerHTML = "";

    const funnel = metrics.funnel || {
      discovered: 0,
      intake: 0,
      tailoring: 0,
      ready_to_apply: 0,
      applied: 0,
      interviewing: 0,
      offer: 0,
    };

    const maxCount = Math.max(1, ...Object.values(funnel).filter((v) => typeof v === "number"));

    const card = document.createElement("div");
    card.className = "hunter-metrics-card";

    const title = document.createElement("h4");
    title.textContent = "Application Conversion Funnel";
    card.appendChild(title);

    const stages = [
      { key: "discovered", label: "Discovered" },
      { key: "intake", label: "Intake / Fetched" },
      { key: "ready_to_apply", label: "Ready to Apply" },
      { key: "applied", label: "Submitted / Applied" },
      { key: "interviewing", label: "Interviews" },
      { key: "offer", label: "Offers" },
    ];

    const chart = document.createElement("div");
    chart.className = "hunter-funnel-chart";

    stages.forEach((stage) => {
      const count = funnel[stage.key] || 0;
      const pct = Math.round((count / maxCount) * 100);

      const row = document.createElement("div");
      row.className = "hunter-funnel-row";

      const label = document.createElement("div");
      label.className = "hunter-funnel-label";
      setSafeText(label, stage.label);

      const track = document.createElement("div");
      track.className = "hunter-funnel-track";

      const bar = document.createElement("div");
      bar.className = "hunter-funnel-bar";
      bar.style.width = `${pct}%`;

      track.appendChild(bar);

      const countEl = document.createElement("div");
      countEl.className = "hunter-funnel-count";
      setSafeText(countEl, String(count));

      row.appendChild(label);
      row.appendChild(track);
      row.appendChild(countEl);

      chart.appendChild(row);
    });

    card.appendChild(chart);
    container.appendChild(card);
  }

  return { loadMetrics };
}
