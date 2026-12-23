/** What a failed request says to the reader. */

/** A refused request. `status` is absent when no answer came back. */
export class ApiError extends Error {
  readonly status: number;
  /** Login only: the one 403 on that route means "confirm your email first". */
  needsEmailVerification = false;

  constructor(message: string, status: number) {
    super(message);
    this.name = "ApiError";
    this.status = status;
  }
}

/** FastAPI's `detail`: a string, or a list of validation errors. */
export function getErrorMessage(body: unknown, fallback: string): string {
  if (typeof body !== "object" || body === null || !("detail" in body)) return fallback;
  const { detail } = body;
  if (typeof detail === "string") return detail;
  if (!Array.isArray(detail)) return fallback;
  return detail
    .map((item: unknown) => {
      if (typeof item === "string") return item;
      const { msg, detail: inner } = (item ?? {}) as { msg?: unknown; detail?: unknown };
      if (typeof msg === "string" && msg) return msg;
      return typeof inner === "string" && inner ? inner : JSON.stringify(item);
    })
    .join(", ");
}

// What fetch() rejects with when no response came back at all, per engine:
// Chromium, Firefox, Safari, and older WebKit.
const NETWORK_FAILURE = /failed to fetch|networkerror|load failed|network request failed/i;

/** The line a form shows for a thrown error, never the engine's own wording. */
export function errorMessageFor(error: unknown, fallback: string): string {
  if (error instanceof TypeError && NETWORK_FAILURE.test(error.message)) {
    return "Couldn't reach the server. Check your connection and try again.";
  }
  return (error instanceof Error && error.message) || fallback;
}

/** The parsed body of a successful response, or a thrown `ApiError`. */
export async function readJson<T>(response: Response, fallback: string): Promise<T> {
  if (!response.ok) {
    const body: unknown = await response.json().catch(() => ({}));
    throw new ApiError(getErrorMessage(body, fallback), response.status);
  }
  return (await response.json()) as T;
}
