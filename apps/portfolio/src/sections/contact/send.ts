import { apiReady, apiUrl } from "@shared/api-client/base.ts";
import { CONTACT_EMAIL } from "@/content/profile";

export const SUBJECT = "New portfolio message from rjasti.com";
const TIMEOUT_MS = 10_000;

export interface Message {
  name: string;
  email: string;
  message: string;
  /** Left empty by people. Both services drop a message that fills it. */
  _honey: string;
}

export type Transport = "first_party" | "formsubmit";
export type Failure = "timeout" | "rate_limited" | "rejected" | "network";

export class SendError extends Error {
  readonly failure: Failure;

  constructor(failure: Failure, cause?: unknown) {
    super(`The message was not sent: ${failure}`, { cause });
    this.name = "SendError";
    this.failure = failure;
  }
}

/** Null when the service could not be reached. Each attempt gets the full time. */
async function post(url: string, body: object): Promise<Response | null> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
  try {
    return await fetch(url, {
      method: "POST",
      headers: { Accept: "application/json", "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (error) {
    if (controller.signal.aborted) throw new SendError("timeout", error);
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Sends through our own API, and through FormSubmit when that most likely sent
 * nothing: it could not be reached, or its mail server failed (502). A lost
 * answer looks the same as a lost request, and then the message arrives twice,
 * which is better than not at all. One that timed out probably did arrive, so
 * it is not sent again. Any other refusal is an answer, and stands.
 */
export async function sendMessage(message: Message): Promise<Transport> {
  await apiReady();
  const own = await post(apiUrl("/contact"), message);
  if (own?.ok) return "first_party";
  if (own && own.status !== 502) {
    throw new SendError(own.status === 429 ? "rate_limited" : own.status === 422 ? "rejected" : "network");
  }
  const relay = await post(`https://formsubmit.co/ajax/${CONTACT_EMAIL}`, { _subject: SUBJECT, ...message });
  if (!relay?.ok) throw new SendError("network");
  return "formsubmit";
}
