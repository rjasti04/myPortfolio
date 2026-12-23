import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { onTestFinished } from "vitest";
import { App } from "@/app/App";
import { createInbox } from "@/app/inbox";
import { applications, setup, tokenFor, user } from "../stand-in";

const API = "https://rjasti.com/api";

/** What a route answers: a body, or a function of the request. */
type Answer = unknown | ((sent: Sent) => unknown);
export interface Sent {
  route: string;
  json: unknown;
  /** A multipart body, as it was sent. */
  form?: FormData;
  headers: Headers;
  token: string | null;
}

export const status = (code: number, detail?: unknown): Response => Response.json({ detail }, { status: code });

/** Signs an account in, as the main site's log-in leaves it. */
export function logIn(id = user().id): void {
  localStorage.setItem("rj_access_token", tokenFor(id));
  localStorage.setItem("rj_refresh_token", "refresh");
}

/**
 * Stands in for the API: each route answers as told, and the app's own routes have an
 * answer unless the test gives another. Returns the requests as they are sent.
 */
export function serve(answers: Record<string, Answer> = {}) {
  const routes: Record<string, Answer> = {
    "GET /auth/me": user(),
    "GET /hunter/applications": applications([]),
    "GET /hunter/suggestions": { items: [] },
    "GET /hunter/follow-ups": { items: [] },
    "GET /hunter/setup": setup({ complete: true }),
    ...answers,
  };
  const sent: Sent[] = [];

  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (!url.startsWith(API)) throw new Error(`The page asked ${url}`);
    const route = `${init?.method ?? "GET"} ${url.slice(API.length)}`;
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
    const form = init?.body instanceof FormData ? init.body : undefined;
    const request = { route, json: body, form, headers, token: headers.get("Authorization") };
    sent.push(request);
    if (!Object.hasOwn(routes, route)) throw new Error(`No answer for ${route}`);
    const answer = routes[route];
    const result: unknown = typeof answer === "function" ? await answer(request) : answer;
    return result instanceof Response ? result.clone() : Response.json(result);
  };

  return {
    sent,
    routes,
    /** The requests to one route. */
    to: (route: string) => sent.filter((request) => request.route === route),
  };
}

/**
 * Opens an address of the app, with an API that answers as told. Returns the requests as
 * they are sent, so a test can say what was asked and what was not.
 */
export async function open(
  address: string,
  answers: Record<string, Answer> = {},
  { isLoggedIn = true }: { isLoggedIn?: boolean } = {},
) {
  if (isLoggedIn) logIn();
  const api = serve(answers);
  window.history.replaceState(null, "", `/hunter${address}`);
  const inbox = createInbox(window);
  onTestFinished(() => inbox.close());
  const view = render(<App inbox={inbox} />);
  return { ...view, ...api, user: userEvent.setup() };
}

export const address = () => window.location.pathname + window.location.search + window.location.hash;

export const heading = (name: string | RegExp) => screen.findByRole("heading", { level: 1, name });

/** Another tab changed what is stored. */
export const fromAnotherTab = (key: string | null) =>
  act(() => window.dispatchEvent(new StorageEvent("storage", { key })));

/** An answer that comes when the test says so. */
export function later<T>() {
  let give: (value: T) => void = () => {};
  const answer = new Promise<T>((resolve) => {
    give = resolve;
  });
  return { answer, give };
}

/** Lets everything that is already on its way arrive. */
export const settle = () => act(() => new Promise((resolve) => setTimeout(resolve, 20)));

export { act, screen, waitFor };
