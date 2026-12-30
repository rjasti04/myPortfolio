/**
 * Deterministic institutional financial & operational formatters.
 *
 * Every null/undefined/NaN value prints as an em-dash ("—") rather than
 * inventing a zero nobody measured. Positive signed values explicitly include
 * "+" and negative values use a typographic minus "−".
 */

const isFiniteNum = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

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

/**
 * Axis labels. They keep up to four decimals and drop trailing zeros, so the steps between
 * them decide how precise they are and no label shows twice.
 */
export function fmtAxis(value: number, kind: "pct" | "num" | "money" = "num"): string {
  const scaled = kind === "pct" ? value * 100 : value;
  const digits = Math.abs(scaled).toLocaleString("en-US", { maximumFractionDigits: 4 });
  const sign = scaled < 0 && digits !== "0" ? "−" : "";
  return `${sign}${kind === "money" ? "$" : ""}${digits}${kind === "pct" ? "%" : ""}`;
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

/** A session date (`YYYY-MM-DD`) as "Dec 18", read as a calendar day and never shifted by time zone. */
export function fmtDay(value: string | null | undefined, { year = false } = {}): string {
  if (!value) return "—";
  const date = new Date(`${value.slice(0, 10)}T00:00:00`);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString("en-US", { month: "short", day: "numeric", year: year ? "numeric" : undefined });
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

/** Words a stored key shortens, or spells in small letters. */
const KEY_WORDS: Record<string, string> = {
  dd: "drawdown",
  dsr: "DSR",
  etf: "ETF",
  etfs: "ETFs",
  inv: "inverse",
  pbo: "PBO",
  sma: "SMA",
  us: "US",
  vol: "volatility",
};

/** A stored key such as `inv_vol` as words: "Inverse volatility". */
export function humanize(value: string | null | undefined): string {
  const words = value?.split(/[_\-\s]+/).filter(Boolean) ?? [];
  if (words.length === 0) return "—";
  const text = words.map((word) => (Object.hasOwn(KEY_WORDS, word) ? KEY_WORDS[word] : word)).join(" ");
  return text.charAt(0).toUpperCase() + text.slice(1);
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
