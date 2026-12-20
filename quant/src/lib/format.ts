/**
 * Deterministic institutional financial & operational formatters.
 *
 * Every null/undefined/NaN value prints as an em-dash ("—") rather than
 * inventing a zero nobody measured. Positive signed values explicitly include
 * "+" and negative values use a typographic minus "−".
 */

const isFiniteNum = (value: unknown): value is number =>
  typeof value === "number" && Number.isFinite(value);

export function fmtMoney(value: number | null | undefined, decimals = 2): string {
  if (!isFiniteNum(value)) return "—";
  const sign = value < 0 ? "−" : "";
  const abs = Math.abs(value);
  return `${sign}$${abs.toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}`;
}

export function fmtSignedMoney(value: number | null | undefined, decimals = 2): string {
  if (!isFiniteNum(value)) return "—";
  const prefix = value > 0 ? "+" : value < 0 ? "−" : "";
  const abs = Math.abs(value);
  return `${prefix}$${abs.toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}`;
}

export function fmtPct(value: number | null | undefined, decimals = 2): string {
  if (!isFiniteNum(value)) return "—";
  const sign = value < 0 ? "−" : "";
  return `${sign}${(Math.abs(value) * 100).toFixed(decimals)}%`;
}

export function fmtSignedPct(value: number | null | undefined, decimals = 2): string {
  if (!isFiniteNum(value)) return "—";
  const prefix = value > 0 ? "+" : value < 0 ? "−" : "";
  return `${prefix}${(Math.abs(value) * 100).toFixed(decimals)}%`;
}

export function fmtNum(value: number | null | undefined, decimals = 2): string {
  if (!isFiniteNum(value)) return "—";
  const sign = value < 0 ? "−" : "";
  return `${sign}${Math.abs(value).toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}`;
}

export function fmtSignedNum(value: number | null | undefined, decimals = 2): string {
  if (!isFiniteNum(value)) return "—";
  const prefix = value > 0 ? "+" : value < 0 ? "−" : "";
  return `${prefix}${Math.abs(value).toLocaleString("en-US", {
    minimumFractionDigits: decimals,
    maximumFractionDigits: decimals,
  })}`;
}

export function fmtBps(value: number | null | undefined, decimals = 1): string {
  if (!isFiniteNum(value)) return "—";
  return `${fmtNum(value, decimals)} bp`;
}

export function fmtDate(value: string | Date | null | undefined, { time = true } = {}): string {
  if (!value) return "—";
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return String(value);
  if (!time) {
    return date.toLocaleDateString("en-US", {
      year: "numeric",
      month: "short",
      day: "2-digit",
    });
  }
  return date.toLocaleString("en-US", {
    year: "numeric",
    month: "short",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function fmtAge(seconds: number | null | undefined): string {
  if (!isFiniteNum(seconds)) return "—";
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${m % 60}m ago`;
  const d = Math.floor(h / 24);
  return `${d}d ago`;
}

export function humanize(value: string | null | undefined): string {
  if (!value) return "—";
  const cleaned = value.replace(/[_-]+/g, " ").trim();
  if (!cleaned) return "—";
  return cleaned.charAt(0).toUpperCase() + cleaned.slice(1);
}

export function escapeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? "" : String(value);
  // Neutralize spreadsheet formula prefixes including leading newlines/whitespace (CWE-1236)
  const safe = /^(?:[\t\r\n]|\s*[=+\-@])/.test(raw) ? `'${raw}` : raw;
  if (/[",\r\n]/.test(safe)) {
    return `"${safe.replace(/"/g, '""')}"`;
  }
  return safe;
}

export function buildCsv(headers: string[], rows: unknown[][]): string {
  const lines = [headers.map(escapeCsvCell).join(",")];
  for (const row of rows) {
    lines.push(row.map(escapeCsvCell).join(","));
  }
  return lines.join("\r\n");
}
