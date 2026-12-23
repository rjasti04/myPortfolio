import { type AuthenticatedInit, authenticatedFetch, isRejectedResponse } from "@shared/auth/session.ts";
import { MESSAGES } from "./messages";

/** One field a 422 names: the path in the body, and what the server says about it. */
export interface Problem {
  path: string[];
  message: string;
}

/** A request that failed. `message` is a sentence for the reader. */
export class HunterError extends Error {
  /** 0 when no answer came back. */
  readonly status: number;
  /** The server's word for what is wrong, such as `version_conflict`. */
  readonly code: string | null;
  readonly problems: Problem[];
  /** The account may not use Hunter any more, or its session has ended. */
  readonly isDenied: boolean;

  constructor(status: number, detail: unknown = null, isRefused = false) {
    const problems = problemsIn(detail);
    super(describe(status, detail, problems, isRefused));
    this.name = "HunterError";
    this.status = status;
    this.code = typeof detail === "string" ? detail : null;
    this.problems = problems;
    // These 403s are about the step-up: one asks for the password, which a dialog answers,
    // and the other says that two-step login is not set up. Neither takes Hunter away.
    this.isDenied = isRefused && !NOT_REFUSALS.has(detail as string);
  }
}

const NOT_REFUSALS = new Set(["step_up_required", "totp_required_for_step_up"]);

function problemsIn(detail: unknown): Problem[] {
  if (!Array.isArray(detail)) return [];
  return detail.map((item: unknown) => {
    const { loc, msg } = (item ?? {}) as { loc?: unknown; msg?: unknown };
    const path = Array.isArray(loc) ? loc.map(String).filter((part) => part !== "body") : [];
    return { path, message: typeof msg === "string" ? msg : "is not valid" };
  });
}

/** A server word this app has not learnt yet is shown as sent, which React writes as text. */
function describe(status: number, detail: unknown, problems: Problem[], isRefused: boolean): string {
  const code = typeof detail === "string" ? detail : null;
  if (code && Object.hasOwn(MESSAGES, code)) return MESSAGES[code] as string;
  if (status === 0) return "Could not reach the API. Check the connection and try again.";
  if (status === 401 && !isRefused) return "Your session could not be renewed just now. Try again.";
  if (status === 401 || status === 403) return "This account no longer has access.";
  if (status === 404) return "Not found. It may have been removed.";
  if (status === 409) return "This changed since it was loaded. Reload and try again.";
  if (status === 413) return "That is too large to upload.";
  if (status === 415) return "That file type is not supported. Upload a PDF or a Word document.";
  if (status === 422 && !code) {
    const [first] = problems;
    if (!first) return "Some fields are not valid. Check the form and try again.";
    return `Check ${first.path.join(".") || "the form"}: ${first.message}.`;
  }
  if (status === 429) return "Too many requests. Wait a moment and try again.";
  if (code && code.length <= 200) return code;
  return "Something went wrong. Try again.";
}

interface Request extends Omit<AuthenticatedInit, "body"> {
  /** Sent as the body. */
  json?: unknown;
  /** Sent as it is, a multipart body. The browser writes its `Content-Type`, with the boundary. */
  body?: FormData;
}

/** The answer to a request under `/hunter`, or a thrown `HunterError`. */
export async function respond(path: string, { json, body, headers, ...init }: Request = {}): Promise<Response> {
  let response: Response;
  try {
    response = await authenticatedFetch(`/hunter${path}`, {
      ...init,
      ...(json === undefined
        ? { body, headers }
        : { body: JSON.stringify(json), headers: { ...headers, "Content-Type": "application/json" } }),
    });
  } catch {
    throw new HunterError(0);
  }
  if (response.ok) return response;
  const answer: unknown = await response.json().catch(() => null);
  const detail = typeof answer === "object" && answer !== null && "detail" in answer ? answer.detail : null;
  throw new HunterError(response.status, detail, isRejectedResponse(response));
}

/** The same, read as JSON. */
export async function request<T>(path: string, init?: Request): Promise<T> {
  const response = await respond(path, init);
  if (response.status === 204) return undefined as T;
  try {
    return (await response.json()) as T;
  } catch {
    throw new HunterError(0);
  }
}

/** The sentence for whatever was thrown. */
export const messageOf = (error: unknown): string =>
  error instanceof HunterError ? error.message : "Something went wrong. Try again.";

export const hasCode = (error: unknown, code: string): boolean => error instanceof HunterError && error.code === code;
export const isConflict = (error: unknown): boolean => error instanceof HunterError && error.status === 409;
