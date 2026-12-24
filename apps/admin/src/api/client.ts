import { type AuthenticatedInit, authenticatedFetch, isRejectedResponse } from "@shared/auth/session.ts";
import { SENTENCES } from "./messages";

/** One field a 422 names: the path in the body, and what the server says about it. */
export interface Problem {
  path: string[];
  message: string;
}

/** A request that failed. `message` is a sentence for the reader. */
export class AdminError extends Error {
  /** 0 when no answer came back. */
  readonly status: number;
  /** The server's `detail`, when it is a string. */
  readonly code: string | null;
  readonly problems: Problem[];
  /**
   * The server refused the account: its session ended, or it may no longer use this part of
   * the page. The gate asks `/auth/me` again. A 401 whose renewal only failed for want of a
   * connection is not one.
   */
  readonly isDenied: boolean;
  /** The whole answer, read as JSON, for a route that says more than its `detail`. */
  readonly body: unknown;

  constructor(status: number, detail: unknown = null, isRefused = false, body: unknown = null) {
    const problems = problemsIn(detail);
    super(describe(status, detail, problems, isRefused));
    this.name = "AdminError";
    this.status = status;
    this.code = typeof detail === "string" ? detail : null;
    this.problems = problems;
    this.isDenied = isRefused;
    this.body = body;
  }
}

function problemsIn(detail: unknown): Problem[] {
  if (!Array.isArray(detail)) return [];
  return detail.map((item: unknown) => {
    const { loc, msg } = (item ?? {}) as { loc?: unknown; msg?: unknown };
    const path = Array.isArray(loc) ? loc.map(String).filter((part) => part !== "body" && part !== "query") : [];
    return { path, message: typeof msg === "string" ? msg : "is not valid" };
  });
}

function describe(status: number, detail: unknown, problems: Problem[], isRefused: boolean): string {
  const said = typeof detail === "string" && detail.length <= 200 ? detail : null;
  if (status === 0) return SENTENCES.unreachable;
  if (status === 401 && !isRefused) return SENTENCES.notRenewed;
  if (status === 401 || status === 403) return SENTENCES.denied;
  if (said) return said;
  if (status === 404) return SENTENCES.notFound;
  if (status === 409) return SENTENCES.conflict;
  if (status === 422) {
    const [first] = problems;
    if (!first) return SENTENCES.invalid;
    return `Check ${first.path.join(".") || "the form"}: ${first.message}.`;
  }
  if (status === 429) return SENTENCES.tooMany;
  return SENTENCES.failed;
}

interface Request extends Omit<AuthenticatedInit, "body"> {
  /** Sent as the JSON body. */
  json?: unknown;
}

/**
 * The answer to an API path, such as `/admin/users?limit=50`, or a thrown `AdminError`.
 * Put each id in a path through `encodeURIComponent`.
 */
export async function respond(path: string, { json, headers, ...init }: Request = {}): Promise<Response> {
  let response: Response;
  try {
    response = await authenticatedFetch(path, {
      ...init,
      ...(json === undefined
        ? { headers }
        : { body: JSON.stringify(json), headers: { ...headers, "Content-Type": "application/json" } }),
    });
  } catch (error) {
    // Aborted on purpose, as when the window changes: not a failure to show.
    if (init.signal?.aborted) throw error;
    throw new AdminError(0);
  }
  if (response.ok) return response;
  const answer: unknown = await response.json().catch(() => null);
  const detail = typeof answer === "object" && answer !== null && "detail" in answer ? answer.detail : null;
  throw new AdminError(response.status, detail, isRejectedResponse(response), answer);
}

/** The same, read as JSON. A 204 is `undefined`. */
export async function request<T>(path: string, init?: Request): Promise<T> {
  const response = await respond(path, init);
  if (response.status === 204) return undefined as T;
  try {
    return (await response.json()) as T;
  } catch {
    throw new AdminError(0);
  }
}

/** The sentence for whatever was thrown. */
export const messageOf = (error: unknown): string => (error instanceof AdminError ? error.message : SENTENCES.failed);

export const isConflict = (error: unknown): boolean => error instanceof AdminError && error.status === 409;
