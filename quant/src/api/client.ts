import { authenticatedFetch, getApiBaseUrl, isRejectedResponse } from "./auth";
import { describeApiError } from "./messages";
import type { TickerIssue } from "./types";

export const QUANT_API_DENIED_EVENT = "quant-api-denied";
export const QUANT_API_NOT_FOUND_EVENT = "quant-api-not-found";

export interface QuantApiResult<T> {
  ok: boolean;
  status: number;
  rejected: boolean;
  data: T | null;
  detail: unknown;
  code: string | null;
  issues: TickerIssue[];
  message: string;
}

export class QuantApiError extends Error {
  status: number;
  rejected: boolean;
  code: string | null;
  detail: unknown;
  issues: TickerIssue[];

  constructor(result: QuantApiResult<unknown>) {
    super(result.message);
    this.name = "QuantApiError";
    this.status = result.status;
    this.rejected = result.rejected;
    this.code = result.code;
    this.detail = result.detail;
    this.issues = result.issues;
  }
}

export function quantUrl(path: string): string {
  const suffix = path.startsWith("/") ? path : `/${path}`;
  return `${getApiBaseUrl()}/quant${suffix}`;
}

const NON_REVOCATION_403_CODES = new Set(["step_up_required", "totp_required_for_step_up"]);

export function isDeniedResult(result: {
  status: number;
  code: string | null;
  rejected?: boolean;
}): boolean {
  if (result.status === 401) return result.rejected !== false;
  return result.status === 403 && !NON_REVOCATION_403_CODES.has(result.code ?? "");
}

export async function quantSend<T>(
  path: string,
  options: { method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; json?: unknown } = {}
): Promise<QuantApiResult<T>> {
  const { method = "GET", json } = options;
  const init: RequestInit = { method };
  if (json !== undefined) {
    init.body = JSON.stringify(json);
    init.headers = { "Content-Type": "application/json" };
  }

  let response: Response;
  try {
    response = await authenticatedFetch(quantUrl(path), init);
  } catch {
    const status = 0;
    return {
      ok: false,
      status,
      rejected: false,
      data: null,
      detail: null,
      code: null,
      issues: [],
      message: describeApiError({ status, code: null, detail: null }),
    };
  }

  let data: unknown = null;
  if (response.status !== 204) {
    data = await response.json().catch(() => null);
  }

  const detail =
    data && typeof data === "object" && !Array.isArray(data)
      ? ((data as { detail?: unknown }).detail ?? null)
      : null;

  let code: string | null = typeof detail === "string" ? detail : null;
  let issues: TickerIssue[] = [];
  if (
    detail &&
    typeof detail === "object" &&
    !Array.isArray(detail) &&
    typeof (detail as { code?: unknown }).code === "string"
  ) {
    code = (detail as { code: string }).code;
    const rawIssues = (detail as { issues?: unknown }).issues;
    issues = Array.isArray(rawIssues) ? (rawIssues as TickerIssue[]) : [];
  }

  const result: QuantApiResult<T> = {
    ok: response.ok,
    status: response.status,
    rejected: isRejectedResponse(response),
    data: response.ok ? (data as T) : null,
    detail,
    code,
    issues,
    message: response.ok ? "" : describeApiError({ status: response.status, code, detail }),
  };

  // Notify AuthContext centrally for all direct quantSend() mutations/searches so
  // mid-session revocation (401/403) and QUANT_ENABLED=false (404) evict private
  // cache immediately; skip /overview to avoid re-triggering AuthContext's own probe.
  const normalizedPath = path.startsWith("/") ? path : `/${path}`;
  if (!result.ok && normalizedPath !== "/overview" && typeof window !== "undefined") {
    if (isDeniedResult(result)) {
      window.dispatchEvent(new Event(QUANT_API_DENIED_EVENT));
    } else if (result.status === 404) {
      window.dispatchEvent(new Event(QUANT_API_NOT_FOUND_EVENT));
    }
  }

  return result;
}

export async function quantFetchOrThrow<T>(
  path: string,
  options?: { method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE"; json?: unknown }
): Promise<T> {
  const result = await quantSend<T>(path, options);
  if (!result.ok || result.data === null) {
    throw new QuantApiError(result);
  }
  return result.data;
}
