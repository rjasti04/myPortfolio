/**
 * The Limits tab: the account-wide dollar limits (`/quant/limits`), the
 * portfolio limits (`/quant/portfolio-limits`) and the per-deployment risk
 * budgets (`/quant/budgets`).
 *
 * The portfolio limits' C2 values are ceilings (contract A10): an `max`
 * limit may only go lower than its default, a `loss` trigger only nearer
 * zero, and a soft limit must be tighter than its hard one. The inputs carry
 * those bounds so a looser value is caught before it is sent. Raising or
 * loosening anything stored is a step-up; the server decides, and the
 * dialog opens only when it asks.
 */

import { describe, send } from "./api.js";
import { withStepUp } from "./step-up.js";
import {
  announce,
  badge,
  busy,
  button,
  card,
  clearInvalid,
  el,
  emptyState,
  facts,
  failure,
  field,
  flagInvalid,
  fmtMoney,
  fmtNum,
  fmtPct,
  humanize,
  input,
  loading,
  message,
  numberField,
  readAll,
  readNumber,
} from "./dom.js";

const MONEY = { min: 0.01, max: 10000000000, decimals: 2 };
const same = (a, b) => (a === null || b === null ? a === b : Math.abs(a - b) < 1e-9);

/** The rule a portfolio limit's value must keep (contract A5, A10): a `max` limit is
 *  positive and a `loss` trigger negative, zero refused either way as the server refuses it
 *  (R90). */
export function limitRule(direction, fallback) {
  if (direction === "loss") return { min: fallback ?? -1, below: 0, decimals: 6 };
  return { above: 0, max: fallback ?? 5, decimals: 6 };
}

export function createLimits(panel, ctx) {
  let seq = 0;
  const live = (mine) => mine === seq && ctx.current();

  function refuse(slot, result) {
    if (ctx.isDenied(result)) return ctx.onDenied();
    slot.replaceChildren(message(describe(result), "error"));
    return undefined;
  }

  /** PUT through a step-up when the server asks; reloads the tab on success. */
  async function save(btn, slot, path, json, done) {
    const mine = seq;
    const result = await busy(btn, () =>
      withStepUp(ctx.user(), () => send(path, { method: "PUT", json }), { current: () => live(mine) })
    );
    if (!live(mine) || !result) return;
    if (!result.ok) return refuse(slot, result);
    announce(done);
    ctx.invalidate?.("overview");
    load();
  }

  function globalCard(data) {
    const row = data.limits || {};
    const { node, body } = card({ title: "Account-wide limits", iconName: "scale-balanced", meta: data.limits ? null : "Not set" });
    body.appendChild(
      facts([
        ["Allocated now", fmtMoney(data.allocated_total)],
        ["Active deployments", String(data.active_deployments ?? 0)],
      ])
    );
    const form = el("div", "quant-grid");
    const cap = numberField("Total capital cap ($)", row.total_capital_cap, MONEY, { name: "total_capital_cap" });
    const order = numberField("Max per order ($)", row.max_order_notional, MONEY, { name: "max_order_notional" });
    const daily = numberField("Max traded per day ($)", row.max_daily_notional, MONEY, { name: "max_daily_notional" });
    const active = numberField("Max active deployments", row.max_active_deployments, { integer: true, min: 1, max: 50 }, { name: "max_active_deployments" });
    const vol = numberField("Account volatility target", row.account_vol_target ?? 0.1, { above: 0, max: 0.25, decimals: 6 }, {
      hint: "A fraction, e.g. 0.10 for 10% a year.",
      name: "account_vol_target",
    });
    form.append(cap.wrap, order.wrap, daily.wrap, active.wrap, vol.wrap);
    const slot = el("div", "quant-msg-slot");
    const submit = button("Save account limits", { variant: "primary", iconName: "check", note: "Raising a limit needs re-authentication" });
    submit.addEventListener("click", () => {
      const values = readAll(
        [cap, order, daily, active, vol].map((part) => [part.control, part.rule]),
        body,
        slot
      );
      if (!values) return;
      const [total, maxOrder, maxDaily, maxActive, target] = values;
      if (maxOrder > maxDaily) return flagInvalid(order.control, slot, "The per-order cap cannot be above the daily cap.");
      save(
        submit,
        slot,
        "/limits",
        { total_capital_cap: total, max_order_notional: maxOrder, max_daily_notional: maxDaily, max_active_deployments: maxActive, account_vol_target: target },
        "Account limits saved."
      );
    });
    body.append(form, submit, slot);
    return node;
  }

  function portfolioCard(data) {
    const { node, body } = card({ title: "Portfolio limits (C2)", iconName: "sliders" });
    body.appendChild(
      el(
        "p",
        "quant-hint",
        "The defaults are the loosest values allowed. A maximum may only go lower; a loss trigger only nearer zero; a soft limit must be tighter than its hard one."
      )
    );
    const rows = data.limits || [];
    if (!rows.length) {
      body.appendChild(emptyState("No portfolio limits reported."));
      return node;
    }
    const wrap = el("div", "admin-table-wrap");
    const table = el("table", "admin-table quant-limits-table");
    table.appendChild(el("caption", "sr-only", "Portfolio limits"));
    const head = el("tr");
    for (const label of ["Limit", "Soft", "Hard", "Default (loosest)", "State"]) {
      const th = el("th", "", label);
      th.scope = "col";
      head.appendChild(th);
    }
    const thead = el("thead");
    thead.appendChild(head);
    const tbody = el("tbody");
    const editors = [];
    for (const row of rows) {
      const tr = el("tr");
      const name = el("th", "", humanize(row.limit_key));
      name.scope = "row";
      name.dataset.label = "Limit";
      tr.appendChild(name);
      const cells = {};
      for (const which of ["soft", "hard"]) {
        const fallback = row[`default_${which}`];
        const rule = { ...limitRule(row.direction, fallback), required: fallback !== null && fallback !== undefined, label: `${humanize(row.limit_key)} (${which})` };
        const control = input("number", {
          name: `${row.limit_key}-${which}`,
          value: row[which] === null || row[which] === undefined ? "" : String(row[which]),
          step: "any",
          min: rule.min,
          max: rule.max,
          inputMode: "decimal",
        });
        control.setAttribute("aria-label", rule.label);
        const td = el("td");
        td.dataset.label = which === "soft" ? "Soft" : "Hard";
        td.appendChild(control);
        tr.appendChild(td);
        cells[which] = { control, rule };
      }
      const defaults = el("td", "", `${fmtNum(row.default_soft, 4)} / ${fmtNum(row.default_hard, 4)} (${row.direction === "loss" ? "loss trigger" : "maximum"})`);
      defaults.dataset.label = "Default (loosest)";
      const stateCell = el("td");
      stateCell.dataset.label = "State";
      stateCell.appendChild(row.is_default ? badge("Default", "muted") : badge("Tightened", "ok", "check"));
      tr.append(defaults, stateCell);
      tbody.appendChild(tr);
      editors.push({ row, cells });
    }
    table.append(thead, tbody);
    wrap.appendChild(table);
    const slot = el("div", "quant-msg-slot");
    const submit = button("Save portfolio limits", { variant: "primary", iconName: "check", note: "Loosening needs re-authentication" });
    submit.addEventListener("click", () => {
      clearInvalid(body);
      const changed = [];
      for (const { row, cells } of editors) {
        const values = {};
        for (const which of ["soft", "hard"]) {
          const { control, rule } = cells[which];
          const result = readNumber(control, rule);
          if (result.error) return flagInvalid(control, slot, result.error);
          values[which] = result.value;
        }
        if (values.soft !== null && values.hard !== null) {
          const looser = row.direction === "loss" ? values.soft < values.hard : values.soft > values.hard;
          if (looser) return flagInvalid(cells.soft.control, slot, `${humanize(row.limit_key)}: the soft limit must be tighter than the hard one.`);
        }
        if (!same(values.soft, row.soft ?? null) || !same(values.hard, row.hard ?? null)) {
          changed.push({ limit_key: row.limit_key, soft: values.soft, hard: values.hard });
        }
      }
      if (!changed.length) {
        slot.replaceChildren(message("Nothing changed.", "info"));
        return;
      }
      save(submit, slot, "/portfolio-limits", { limits: changed }, "Portfolio limits saved.");
    });
    body.append(wrap, submit, slot);
    return node;
  }

  function budgetsCard(data) {
    const { node, body } = card({ title: "Risk budgets", iconName: "layer-group" });
    body.appendChild(
      facts([["Account volatility target", data.account_vol_target === null || data.account_vol_target === undefined ? "Not set" : `${fmtPct(data.account_vol_target)} a year`]])
    );
    const rows = data.budgets || [];
    if (!rows.length) {
      body.appendChild(emptyState("No deployments to budget."));
      return node;
    }
    const grid = el("div", "quant-budgets");
    const editors = [];
    for (const row of rows) {
      const item = el("fieldset", "quant-budget");
      item.appendChild(el("legend", "quant-label", `${row.deployment_name} (${humanize(row.stage)})`));
      const vol = numberField("Budget (annual volatility)", row.is_default ? null : row.budget_vol, { required: false, above: 0, max: 0.25, decimals: 6 }, {
        hint: "Empty: the equal per-cluster default.",
      });
      const cluster = input("text", { value: row.cluster_override ?? "", maxLength: 64, autocomplete: "off" });
      // A visible label, as every other field here has; the legend names the deployment.
      item.append(vol.wrap, field("Cluster override (optional)", cluster));
      grid.appendChild(item);
      editors.push({ row, vol, cluster });
    }
    const slot = el("div", "quant-msg-slot");
    const submit = button("Save budgets", { variant: "primary", iconName: "check", note: "Raising a budget needs re-authentication" });
    submit.addEventListener("click", () => {
      clearInvalid(body);
      const changed = [];
      for (const { row, vol, cluster } of editors) {
        const result = readNumber(vol.control, vol.rule);
        if (result.error) return flagInvalid(vol.control, slot, result.error);
        const clusterText = cluster.value.trim() || null;
        if (!same(result.value, row.is_default ? null : row.budget_vol) || clusterText !== (row.cluster_override ?? null)) {
          changed.push({ deployment_id: row.deployment_id, budget_vol: result.value, cluster_override: clusterText });
        }
      }
      if (!changed.length) {
        slot.replaceChildren(message("Nothing changed.", "info"));
        return;
      }
      save(submit, slot, "/budgets", { budgets: changed }, "Budgets saved.");
    });
    body.append(grid, submit, slot);
    return node;
  }

  /** Research access (ADR-037): every figure, as text, and no edit control -
   *  the three PUTs stay the admin's. */
  function readOnly(global, portfolio, budgets) {
    const row = global.limits || {};
    const account = card({ title: "Account-wide limits", iconName: "scale-balanced", meta: global.limits ? null : "Not set" });
    account.body.appendChild(
      facts([
        ["Allocated now", fmtMoney(global.allocated_total)],
        ["Active deployments", String(global.active_deployments ?? 0)],
        ["Total capital cap", fmtMoney(row.total_capital_cap)],
        ["Max per order", fmtMoney(row.max_order_notional)],
        ["Max traded per day", fmtMoney(row.max_daily_notional)],
        ["Max active deployments", row.max_active_deployments == null ? "Not set" : String(row.max_active_deployments)],
        ["Account volatility target", row.account_vol_target == null ? "Not set" : fmtPct(row.account_vol_target)],
      ])
    );
    const limits = card({ title: "Portfolio limits (C2)", iconName: "sliders" });
    const rows = portfolio.limits || [];
    limits.body.appendChild(
      rows.length
        ? facts(rows.map((item) => [humanize(item.limit_key), `${fmtNum(item.soft ?? item.default_soft, 4)} soft / ${fmtNum(item.hard ?? item.default_hard, 4)} hard${item.is_default ? " (default)" : ""}`]))
        : emptyState("No portfolio limits reported.")
    );
    const budgetCard = card({ title: "Risk budgets", iconName: "layer-group" });
    const budgetRows = budgets.budgets || [];
    budgetCard.body.appendChild(
      budgetRows.length
        ? facts(budgetRows.map((item) => [item.deployment_name, item.is_default ? "Equal per cluster (default)" : fmtPct(item.budget_vol)]))
        : emptyState("No deployments to budget.")
    );
    return [message("The site owner sets these limits; research access shows them only.", "info"), account.node, limits.node, budgetCard.node];
  }

  async function load() {
    const mine = ++seq;
    panel.replaceChildren(loading());
    const results = await Promise.all([send("/limits"), send("/portfolio-limits"), send("/budgets")]);
    if (!live(mine)) return;
    const bad = results.find((result) => !result.ok);
    if (bad) {
      if (ctx.isDenied(bad)) return ctx.onDenied();
      panel.replaceChildren(failure(describe(bad), load));
      return;
    }
    const [global, portfolio, budgets] = results.map((result) => result.data || {});
    if (ctx.research?.()) {
      panel.replaceChildren(...readOnly(global, portfolio, budgets));
      return;
    }
    panel.replaceChildren(globalCard(global), portfolioCard(portfolio), budgetsCard(budgets));
  }

  return {
    load,
    clear() {
      seq += 1;
      panel.replaceChildren();
    },
  };
}
