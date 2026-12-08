/**
 * The Paper tab: the paper ledgers - account NAV (`GET /quant/nav`),
 * allocations by deployment and by ticker (`/exposure`), orders (`/orders`)
 * and fills (`/fills`). PR 4's trading cycle fills them; until then every
 * section says it is empty rather than drawing zeroes. Slippage has no field
 * in the contract yet, so it is described, not computed.
 */

import { dataTable } from "../admin-ui.js";
import { describe, send } from "./api.js";
import { lineChart } from "./charts.js";
import { card, el, emptyState, failure, fmtMoney, fmtNum, fmtPct, formatDate, humanize, loading } from "./dom.js";

export function createPaper(panel, ctx) {
  let seq = 0;

  function section(title, iconName, rows, table, empty) {
    const { node, body } = card({ title, iconName, meta: rows.length ? String(rows.length) : null });
    body.appendChild(rows.length ? table(rows) : emptyState(empty));
    return node;
  }

  function render({ nav, exposure, orders, fills }) {
    const account = nav.account || [];
    const navCard = card({ title: "Account NAV", iconName: "chart-line" });
    navCard.body.appendChild(
      account.length >= 2
        ? lineChart({
            title: "Paper account equity",
            dates: account.map((point) => point.session_date),
            series: [{ name: "Equity", values: account.map((point) => point.equity) }],
            format: (v) => fmtMoney(v),
          })
        : emptyState("No paper NAV yet. It is recorded once the trading cycle runs.")
    );

    const positions = section(
      "Allocations by deployment",
      "layer-group",
      exposure.positions || [],
      (rows) =>
        dataTable({
          caption: "Positions by deployment",
          columns: [
            { key: "deployment_name", label: "Deployment" },
            { key: "symbol", label: "Ticker" },
            { key: "quantity", label: "Quantity", align: "end" },
            { key: "cost_basis", label: "Cost basis", align: "end" },
          ],
          rows,
          cell: (row, column) => (column.key === "cost_basis" ? fmtMoney(row.cost_basis) : column.key === "quantity" ? fmtNum(row.quantity, 4) : row[column.key]),
        }),
      "No paper positions yet."
    );
    const byTicker = section(
      "Exposure by ticker",
      "scale-balanced",
      exposure.by_ticker || [],
      (rows) =>
        dataTable({
          caption: "Exposure by ticker",
          columns: [
            { key: "symbol", label: "Ticker" },
            { key: "quantity", label: "Quantity", align: "end" },
            { key: "cost_basis", label: "Cost basis", align: "end" },
            { key: "deployments", label: "Deployments", align: "end" },
          ],
          rows,
          cell: (row, column) => (column.key === "cost_basis" ? fmtMoney(row.cost_basis) : column.key === "quantity" ? fmtNum(row.quantity, 4) : row[column.key]),
        }),
      "No exposure yet."
    );
    const orderCard = section(
      "Orders",
      "paper-plane",
      orders.orders || [],
      (rows) =>
        dataTable({
          caption: "Paper orders, newest first",
          columns: [
            { key: "created_at", label: "Created" },
            { key: "symbol", label: "Ticker" },
            { key: "side", label: "Side" },
            { key: "intent", label: "Intent" },
            { key: "quantity", label: "Quantity", align: "end" },
            { key: "status", label: "Status" },
            { key: "avg_fill_price", label: "Avg fill", align: "end" },
          ],
          rows,
          cell: (row, column) => {
            if (column.key === "created_at") return formatDate(row.created_at);
            if (column.key === "quantity") return fmtNum(row.quantity, 4);
            if (column.key === "avg_fill_price") return row.avg_fill_price === null ? "—" : fmtNum(row.avg_fill_price, 2);
            if (column.key === "symbol") return row.symbol;
            return humanize(row[column.key]);
          },
        }),
      "No paper orders yet."
    );
    const fillCard = section(
      "Fills",
      "circle-check",
      fills.fills || [],
      (rows) =>
        dataTable({
          caption: "Paper fills, newest first",
          columns: [
            { key: "filled_at", label: "Filled" },
            { key: "symbol", label: "Ticker" },
            { key: "side", label: "Side" },
            { key: "quantity", label: "Quantity", align: "end" },
            { key: "price", label: "Price", align: "end" },
            { key: "source", label: "Source" },
          ],
          rows,
          cell: (row, column) => {
            if (column.key === "filled_at") return formatDate(row.filled_at);
            if (column.key === "quantity") return fmtNum(row.quantity, 4);
            if (column.key === "price") return fmtNum(row.price, 2);
            if (column.key === "symbol") return row.symbol;
            return humanize(row[column.key]);
          },
        }),
      "No fills yet."
    );
    const slippage = card({ title: "Slippage", iconName: "sliders" });
    slippage.body.appendChild(emptyState("Slippage against the decision price is reported once fills arrive."));

    const perDeployment = nav.deployments || [];
    const depNav = card({ title: "Deployment NAV", iconName: "layer-group" });
    if (!perDeployment.some((series) => (series.points || []).length >= 2)) {
      depNav.body.appendChild(emptyState("No deployment NAV yet."));
    } else {
      for (const series of perDeployment) {
        const points = series.points || [];
        if (points.length < 2) continue;
        depNav.body.appendChild(
          lineChart({
            title: `${series.deployment_name}: NAV`,
            dates: points.map((point) => point.session_date),
            series: [{ name: "NAV", values: points.map((point) => point.nav) }],
            // A sub-ledger's NAV is dollars (a money column), not an index (R91).
            format: (v) => fmtMoney(v),
          })
        );
        const last = points[points.length - 1];
        depNav.body.appendChild(el("p", "quant-hint", `Drawdown ${fmtPct(last.drawdown)}, risk budget used ${fmtPct(last.risk_budget_use)}.`));
      }
    }
    panel.replaceChildren(navCard.node, positions, byTicker, orderCard, fillCard, slippage.node, depNav.node);
  }

  async function load() {
    const mine = ++seq;
    panel.replaceChildren(loading());
    const results = await Promise.all(["/nav", "/exposure", "/orders", "/fills"].map((path) => send(path)));
    if (mine !== seq || !ctx.current()) return;
    const bad = results.find((result) => !result.ok);
    if (bad) {
      if (ctx.isDenied(bad)) return ctx.onDenied();
      panel.replaceChildren(failure(describe(bad), load));
      return;
    }
    const [nav, exposure, orders, fills] = results.map((result) => result.data || {});
    render({ nav, exposure, orders, fills });
  }

  return {
    load,
    clear() {
      seq += 1;
      panel.replaceChildren();
    },
  };
}
