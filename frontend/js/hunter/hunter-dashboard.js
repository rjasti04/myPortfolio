/**
 * Hunter Metrics & Analytics Dashboard (R25, R27).
 *
 * Funnel analytics and application metrics rendered with pure DOM bars
 * and KPI summary cards matching the activity-charts.js idiom.
 */

import { authenticatedFetch } from "../auth.js";
import { API_BASE } from "../analytics.js";
import { setSafeText } from "./hunter-gate.js";

export function initDashboard() {
  const container = document.getElementById("hunter-metrics-container");
  const statsContainer = document.getElementById("hunter-metrics-stats");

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

    // 1. KPI Stats Summary Cards
    if (statsContainer) {
      statsContainer.innerHTML = "";

      const totalApps = funnel.discovered || funnel.intake || 0;
      const respRate = metrics.overall_response_rate != null
        ? `${Math.round(metrics.overall_response_rate * 100)}%`
        : "N/A";
      const interviews = funnel.interviewing || 0;
      const offers = funnel.offer || 0;

      const kpis = [
        { label: "Total Applications", value: totalApps },
        { label: "Response Rate", value: respRate },
        { label: "Active Interviews", value: interviews },
        { label: "Offers Received", value: offers },
      ];

      kpis.forEach((kpi) => {
        const card = document.createElement("div");
        card.className = "hunter-kpi-card";

        const val = document.createElement("div");
        val.className = "hunter-kpi-val";
        setSafeText(val, String(kpi.value));

        const lbl = document.createElement("div");
        lbl.className = "hunter-kpi-label";
        setSafeText(lbl, kpi.label);

        card.appendChild(val);
        card.appendChild(lbl);
        statsContainer.appendChild(card);
      });
    }

    // 2. Conversion Funnel Chart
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

    // 3. Breakdowns (if provided)
    if (metrics.breakdowns && typeof metrics.breakdowns === "object" && Object.keys(metrics.breakdowns).length > 0) {
      const breakdownsGrid = document.createElement("div");
      breakdownsGrid.className = "hunter-breakdowns-grid";

      Object.entries(metrics.breakdowns).forEach(([category, dataObj]) => {
        if (!dataObj || typeof dataObj !== "object") return;
        const bCard = document.createElement("div");
        bCard.className = "hunter-breakdown-card";

        const bTitle = document.createElement("h5");
        setSafeText(bTitle, category.replace(/_/g, " ").toUpperCase());
        bCard.appendChild(bTitle);

        Object.entries(dataObj).forEach(([k, v]) => {
          const bRow = document.createElement("div");
          bRow.className = "hunter-answer-row";
          bRow.style.padding = "4px 8px";
          bRow.style.fontSize = "0.8125rem";

          const kSpan = document.createElement("span");
          kSpan.className = "text-secondary";
          setSafeText(kSpan, k);

          const vSpan = document.createElement("strong");
          setSafeText(vSpan, String(v));

          bRow.appendChild(kSpan);
          bRow.appendChild(vSpan);
          bCard.appendChild(bRow);
        });

        breakdownsGrid.appendChild(bCard);
      });

      if (breakdownsGrid.children.length > 0) {
        container.appendChild(breakdownsGrid);
      }
    }
  }

  return { loadMetrics };
}
