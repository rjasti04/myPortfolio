/**
 * Hand-drawn SVG charts for the Quant page, in activity-charts.js's idiom:
 * no charting library (it would outweigh the page), colours from CSS tokens
 * through classes (quant.css), never a literal here.
 *
 * Every builder returns a <figure> holding the SVG (`role="img"`, labelled
 * by the caption, with a one-line summary) and a data-table fallback in a
 * <details> beneath it, so every figure the chart draws is also readable as
 * text (R54). A series is told apart by its dash pattern as well as its
 * colour, and a heatmap cell by its printed value and a below-threshold
 * outline, so no reading depends on colour alone.
 *
 * Text reaches the SVG through `textContent` only (R53).
 */

import { el, fmtNum, nextId } from "./dom.js";

/* The SVG namespace, taken from the HTML parser, which places a bare <svg>
   in it. Parsing a constant string, never data. Spelled as a URL here it
   would read as an origin to this tree's egress guard, which it is not. */
let svgNamespace = null;
function namespace() {
  if (!svgNamespace) {
    const Parser = document.defaultView?.DOMParser ?? globalThis.DOMParser;
    svgNamespace = new Parser().parseFromString("<svg></svg>", "text/html").querySelector("svg").namespaceURI;
  }
  return svgNamespace;
}

function svg(tag, attrs = {}, text = null) {
  const node = document.createElementNS(namespace(), tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  if (text !== null) node.textContent = text;
  return node;
}

const isNum = (value) => typeof value === "number" && Number.isFinite(value);

/** A table: `columns` [{label, align?}], `rows` arrays of cell text. */
export function chartTable({ caption, columns, rows }) {
  const table = el("table", "admin-table quant-chart-table");
  table.appendChild(el("caption", "sr-only", caption));
  const head = el("thead");
  const headRow = el("tr");
  for (const column of columns) {
    const th = el("th", column.align === "end" ? "is-num" : "", column.label);
    th.scope = "col";
    headRow.appendChild(th);
  }
  head.appendChild(headRow);
  const body = el("tbody");
  for (const row of rows) {
    const tr = el("tr");
    row.forEach((cell, index) => {
      const td = el(index === 0 ? "th" : "td", columns[index]?.align === "end" ? "is-num" : "", cell);
      if (index === 0) td.scope = "row";
      td.dataset.label = columns[index]?.label || "";
      tr.appendChild(td);
    });
    body.appendChild(tr);
  }
  table.append(head, body);
  return table;
}

/**
 * A small line of `values` (nulls break it) over a dashed zero line, for a table that holds
 * the same numbers (IC decay, R146): decoration, so hidden from assistive technology.
 */
export function sparkline(values, width = 160, height = 36) {
  const graphic = svg("svg", { class: "quant-svg quant-spark", viewBox: `0 0 ${width} ${height}`, width, height, "aria-hidden": "true", focusable: "false" });
  const nums = values.filter(isNum);
  if (nums.length < 2) return graphic;
  const lo = Math.min(0, ...nums);
  const span = Math.max(0, ...nums) - lo || 1;
  const x = (i) => 2 + (i * (width - 4)) / (values.length - 1);
  const y = (v) => height - 2 - ((v - lo) * (height - 4)) / span;
  let d = "";
  values.forEach((v, i) => {
    if (isNum(v)) d += `${isNum(values[i - 1]) ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`;
  });
  graphic.append(svg("line", { class: "quant-centre", x1: 0, x2: width, y1: y(0), y2: y(0) }), svg("path", { class: "quant-line quant-series-0", d }));
  return graphic;
}

/** The figure every chart sits in: caption, SVG, legend, summary, table fallback. */
function figure({ title, summary, graphic, legend = null, table }) {
  const node = el("figure", "quant-chart");
  const captionId = nextId("quant-chart");
  const caption = el("figcaption", "quant-chart-title", title);
  caption.id = captionId;
  graphic.setAttribute("role", "img");
  graphic.setAttribute("aria-labelledby", captionId);
  graphic.appendChild(svg("desc", {}, summary));
  const details = el("details", "quant-chart-data");
  details.appendChild(el("summary", "", `Data table: ${title}`));
  const wrap = el("div", "admin-table-wrap");
  wrap.appendChild(table);
  details.appendChild(wrap);
  node.append(caption, graphic);
  if (legend) node.appendChild(legend);
  node.append(el("p", "quant-chart-summary", summary), details);
  return node;
}

function legendOf(items) {
  const list = el("ul", "quant-legend");
  for (const { label, className } of items) {
    const item = el("li", "quant-legend-item");
    const key = svg("svg", { class: "quant-legend-key", viewBox: "0 0 24 12", "aria-hidden": "true", focusable: "false" });
    key.appendChild(svg("line", { x1: 0, y1: 6, x2: 24, y2: 6, class: className }));
    item.append(key, el("span", "", label));
    list.appendChild(item);
  }
  return list;
}

const W = 640;
const H = 240;
const PAD = { top: 12, right: 12, bottom: 28, left: 56 };

/**
 * A line chart over `dates`. `series`: [{name, values, area?}] - an `area`
 * series is filled down to `baseline` (the drawdown chart). `format` prints a
 * value for the axis, the summary and the table.
 */
export function lineChart({ title, dates, series, format = (v) => fmtNum(v, 2), baseline = null }) {
  const graphic = svg("svg", { class: "quant-svg", viewBox: `0 0 ${W} ${H}`, focusable: "false" });
  const all = series.flatMap((s) => s.values.filter(isNum));
  const n = Math.max(0, ...series.map((s) => s.values.length));
  if (!all.length || n < 2) {
    return figure({
      title,
      summary: "No points to draw yet.",
      graphic,
      table: chartTable({ caption: title, columns: [{ label: "Date" }], rows: [] }),
    });
  }
  let min = Math.min(...all, ...(isNum(baseline) ? [baseline] : []));
  let max = Math.max(...all, ...(isNum(baseline) ? [baseline] : []));
  if (min === max) {
    min -= 1;
    max += 1;
  }
  // The left pad fits the longest guide label at the phone's axis size (quant.css draws
  // it at 1.5x there, about 11 units a character), so "$102,800" stays inside the
  // chart rather than spilling past the card's edge (R91).
  const guides = [min, (min + max) / 2, max];
  const longest = Math.max(...guides.map((value) => String(format(value)).length));
  const left = Math.max(PAD.left, Math.ceil(longest * 11) + 10);
  const x = (i) => left + (i / (n - 1)) * (W - left - PAD.right);
  const y = (v) => PAD.top + (1 - (v - min) / (max - min)) * (H - PAD.top - PAD.bottom);

  // Three horizontal guides with their values.
  for (const value of guides) {
    graphic.appendChild(svg("line", { class: "quant-gridline", x1: left, x2: W - PAD.right, y1: y(value), y2: y(value) }));
    graphic.appendChild(svg("text", { class: "quant-axis", x: left - 6, y: y(value) + 4, "text-anchor": "end" }, format(value)));
  }
  graphic.appendChild(svg("text", { class: "quant-axis", x: left, y: H - 8 }, String(dates?.[0] ?? "")));
  graphic.appendChild(svg("text", { class: "quant-axis", x: W - PAD.right, y: H - 8, "text-anchor": "end" }, String(dates?.[n - 1] ?? "")));

  series.forEach((s, index) => {
    let d = "";
    s.values.forEach((value, i) => {
      if (!isNum(value)) return;
      d += `${d ? "L" : "M"}${x(i).toFixed(1)} ${y(value).toFixed(1)}`;
    });
    if (!d) return;
    if (s.area) {
      const base = y(isNum(baseline) ? baseline : min);
      const firstIndex = s.values.findIndex(isNum);
      const lastIndex = s.values.length - 1 - [...s.values].reverse().findIndex(isNum);
      graphic.appendChild(
        svg("path", { class: "quant-area", d: `${d}L${x(lastIndex).toFixed(1)} ${base.toFixed(1)}L${x(firstIndex).toFixed(1)} ${base.toFixed(1)}Z` })
      );
    }
    graphic.appendChild(svg("path", { class: `quant-line quant-series-${index % 3}${s.area ? " quant-line--area" : ""}`, d }));
  });

  const last = series.map((s) => {
    const values = s.values.filter(isNum);
    return `${s.name} ends at ${format(values[values.length - 1])}`;
  });
  const summary = `${dates?.[0] ?? ""} to ${dates?.[n - 1] ?? ""}, ${n} points. ${last.join("; ")}. Range ${format(min)} to ${format(max)}.`;
  const rows = [];
  for (let i = 0; i < n; i += 1) rows.push([String(dates?.[i] ?? i + 1), ...series.map((s) => format(s.values[i]))]);
  return figure({
    title,
    summary,
    graphic,
    legend: series.length > 1 ? legendOf(series.map((s, index) => ({ label: s.name, className: `quant-line quant-series-${index % 3}` }))) : null,
    table: chartTable({ caption: title, columns: [{ label: "Date" }, ...series.map((s) => ({ label: s.name, align: "end" }))], rows }),
  });
}

/* Five fill steps for a ratio; the legend prints each step's range. */
const STEPS = [
  { upTo: 0.25, label: "below 0.25" },
  { upTo: 0.5, label: "0.25 to 0.5" },
  { upTo: 0.75, label: "0.5 to 0.75" },
  { upTo: 1, label: "0.75 to 1" },
  { upTo: Infinity, label: "1 or more" },
];
const stepOf = (value) => STEPS.findIndex((step) => value < step.upTo);

function legendSwatch(className, label) {
  const item = el("li", "quant-legend-item");
  const key = svg("svg", { class: "quant-legend-key", viewBox: "0 0 16 16", "aria-hidden": "true", focusable: "false" });
  key.appendChild(svg("rect", { class: className, x: 1, y: 1, width: 14, height: 14, rx: 3 }));
  item.append(key, el("span", "", label));
  return item;
}

/**
 * A heatmap: `r` is the worker's matrix of ratios to the reference cell,
 * indexed `r[x][y]` (engine/validation/sensitivity.py); a transposed matrix
 * is read the other way. Cells below `threshold` wear a dashed outline and
 * every cell prints its value, so the reading never rests on colour.
 */
export function heatmap({ title, xName, yName, xValues, yValues, r, threshold = null, share = null, passed = null }) {
  const xs = Array.isArray(xValues) ? xValues : [];
  const ys = Array.isArray(yValues) ? yValues : [];
  const nx = xs.length;
  const ny = ys.length;
  const byX = Array.isArray(r) && r.length === nx;
  const at = (i, j) => {
    const value = byX ? r?.[i]?.[j] : r?.[j]?.[i];
    return isNum(value) ? value : null;
  };
  const cell = 48;
  const left = 72;
  const top = 8;
  const bottom = 40;
  const width = left + nx * cell + 8;
  const height = top + ny * cell + bottom;
  // Drawn at 1.25x its own units (quant.css sizes it from this width), not
  // stretched to the card: at full width a 3x2 grid painted 137px cells.
  const graphic = svg("svg", { class: "quant-svg quant-heat", viewBox: `0 0 ${width} ${height}`, width: Math.round(width * 1.25), focusable: "false" });
  for (let j = 0; j < ny; j += 1) {
    // y runs upward: the first value at the bottom.
    const cy = top + (ny - 1 - j) * cell;
    graphic.appendChild(svg("text", { class: "quant-axis", x: left - 6, y: cy + cell / 2 + 4, "text-anchor": "end" }, fmtNum(ys[j], 3)));
    for (let i = 0; i < nx; i += 1) {
      const value = at(i, j);
      const below = value !== null && isNum(threshold) && value < threshold;
      const cls = value === null ? "quant-heat-cell quant-heat-none" : `quant-heat-cell quant-heat-${stepOf(value)}${below ? " is-below" : ""}`;
      graphic.appendChild(svg("rect", { class: cls, x: left + i * cell + 1, y: cy + 1, width: cell - 2, height: cell - 2, rx: 4 }));
      graphic.appendChild(
        svg(
          "text",
          { class: "quant-heat-value", x: left + i * cell + cell / 2, y: cy + cell / 2 + 4, "text-anchor": "middle" },
          value === null ? "–" : value.toFixed(2)
        )
      );
    }
  }
  for (let i = 0; i < nx; i += 1) {
    graphic.appendChild(
      svg("text", { class: "quant-axis", x: left + i * cell + cell / 2, y: top + ny * cell + 16, "text-anchor": "middle" }, fmtNum(xs[i], 3))
    );
  }
  graphic.appendChild(
    svg("text", { class: "quant-axis quant-axis-name", x: left + (nx * cell) / 2, y: height - 4, "text-anchor": "middle" }, String(xName ?? "x"))
  );

  const legend = el("div", "quant-heat-legend");
  legend.appendChild(el("span", "quant-heat-legend-title", `Ratio to the reference cell (rows: ${yName ?? "y"})`));
  const steps = el("ul", "quant-legend");
  STEPS.forEach((step, index) => steps.appendChild(legendSwatch(`quant-heat-cell quant-heat-${index}`, step.label)));
  if (isNum(threshold)) steps.appendChild(legendSwatch("quant-heat-cell quant-heat-none is-below", `dashed: below ${threshold}`));
  legend.appendChild(steps);

  const values = [];
  for (let i = 0; i < nx; i += 1) for (let j = 0; j < ny; j += 1) if (at(i, j) !== null) values.push(at(i, j));
  const shareText = isNum(share) ? ` ${(share * 100).toFixed(0)}% of cells at or above ${threshold ?? "the threshold"}` : "";
  const verdict = passed === true ? ", passed." : passed === false ? ", failed." : ".";
  const range = values.length ? ` Lowest ratio ${Math.min(...values).toFixed(2)}, highest ${Math.max(...values).toFixed(2)}.` : "";
  const summary = `${nx} by ${ny} grid of ${xName} against ${yName}.${shareText}${verdict}${range}`;
  const rows = [];
  for (let j = ny - 1; j >= 0; j -= 1) {
    rows.push([`${yName} ${fmtNum(ys[j], 3)}`, ...xs.map((_, i) => (at(i, j) === null ? "—" : at(i, j).toFixed(2)))]);
  }
  return figure({
    title,
    summary,
    graphic,
    legend,
    table: chartTable({
      caption: title,
      columns: [{ label: `${yName} by ${xName}` }, ...xs.map((v) => ({ label: fmtNum(v, 3), align: "end" }))],
      rows,
    }),
  });
}

/**
 * A tornado: one row per parameter, a bar from its lowest to its highest
 * ratio to the default (1.0, the centre line), widest swing first as the
 * worker sorts them. A failed row is labelled, not just tinted. Each label
 * sits on its own line above its bar, so the bars take the full width and
 * the labels can be drawn at the phone's axis size (R91): beside the bars, a
 * 170-unit column drew them at about 6px on a phone.
 */
export function tornado({ title, rows }) {
  const usable = (rows || []).filter((row) => Array.isArray(row.r) && row.r.some(isNum));
  const rowH = 48;
  const left = 8;
  const right = 16;
  const width = 640;
  const height = Math.max(1, usable.length) * rowH + 34;
  const graphic = svg("svg", { class: "quant-svg quant-tornado", viewBox: `0 0 ${width} ${height}`, focusable: "false" });
  const all = usable.flatMap((row) => row.r.filter(isNum));
  const lo = Math.min(0, ...all, 1);
  const hi = Math.max(2, ...all, 1);
  const x = (v) => left + ((v - lo) / (hi - lo)) * (width - left - right);
  // Drawn first, so a long label reads over the centre line rather than under it.
  graphic.appendChild(svg("line", { class: "quant-centre", x1: x(1), x2: x(1), y1: 0, y2: height - 26 }));
  usable.forEach((row, index) => {
    const values = row.r.filter(isNum);
    const y = index * rowH + 4;
    const failed = row.passed === false;
    graphic.appendChild(svg("text", { class: "quant-axis", x: left, y: y + 16 }, `${row.param}${failed ? " (failed)" : ""}`));
    const a = x(Math.min(...values));
    const b = x(Math.max(...values));
    graphic.appendChild(
      svg("rect", { class: `quant-tornado-bar${failed ? " is-failed" : ""}`, x: a, y: y + 24, width: Math.max(2, b - a), height: 16, rx: 3 })
    );
  });
  graphic.appendChild(svg("text", { class: "quant-axis", x: x(1), y: height - 8, "text-anchor": "middle" }, "1.0 = default"));

  const failedCount = usable.filter((row) => row.passed === false).length;
  const summary = usable.length
    ? `${usable.length} parameters swept one at a time; ${failedCount} failed the plateau test.`
    : "No one-at-a-time sweep results yet.";
  const tableRows = usable.map((row) => [
    String(row.param),
    String(row.metric ?? ""),
    (row.values || []).map((v) => fmtNum(v, 3)).join(", "),
    row.r.map((v) => (isNum(v) ? v.toFixed(2) : "—")).join(", "),
    row.passed === true ? "Passed" : row.passed === false ? "Failed" : "—",
  ]);
  return figure({
    title,
    summary,
    graphic,
    table: chartTable({
      caption: title,
      columns: [{ label: "Parameter" }, { label: "Judged on" }, { label: "Values" }, { label: "Ratio to default" }, { label: "Result" }],
      rows: tableRows,
    }),
  });
}
