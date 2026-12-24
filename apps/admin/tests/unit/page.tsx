import { act, render, screen, waitFor } from "@testing-library/react";
import { expect } from "vitest";
import userEvent from "@testing-library/user-event";
import type { User } from "@shared/types/auth.ts";
import { App } from "@/app/App";
import { intoApp } from "@/domain/addresses";
import { tokenFor, user } from "../stand-in";

const API = "https://rjasti.com/api";

/** What a route answers: a body, a `Response`, or a function of the request. */
type Answer = unknown | ((sent: Sent) => unknown);
export interface Sent {
  /** `GET /admin/users`, without the query. */
  route: string;
  /** The query, read. */
  query: URLSearchParams;
  json: unknown;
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
 * Stands in for the API: each route answers as told, matched without its query. A route with
 * no answer throws, so an unexpected request fails the test. Returns the requests as sent.
 */
export function serve(answers: Record<string, Answer> = {}) {
  const routes: Record<string, Answer> = { "GET /auth/me": user(), "POST /auth/logout": {}, ...answers };
  const sent: Sent[] = [];

  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (!url.href.startsWith(API)) throw new Error(`The page asked ${url.href}`);
    const route = `${init?.method ?? "GET"} ${url.pathname.slice("/api".length)}`;
    const headers = new Headers(init?.headers);
    const json = typeof init?.body === "string" ? (JSON.parse(init.body) as unknown) : undefined;
    const request = { route, query: url.searchParams, json, headers, token: headers.get("Authorization") };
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

interface Options {
  account?: User;
  isLoggedIn?: boolean;
  /** `address` is the whole path, as typed in the browser (`/admin.html#users`), not one inside the app. */
  isWholePath?: boolean;
}

/**
 * Opens an address of the app (`/`, `/visitors`, `/#logs?level=ERROR`) as `account`, with an
 * API that answers as told. It starts as `main.tsx` does.
 */
export async function open(
  address: string,
  answers: Record<string, Answer> = {},
  { account = user(), isLoggedIn = true, isWholePath = false }: Options = {},
) {
  if (isLoggedIn) logIn(account.id);
  const api = serve({ "GET /auth/me": account, ...answers });
  window.history.replaceState(null, "", isWholePath ? address : `/admin${address}`);
  const into = intoApp(window.location);
  if (into) window.history.replaceState(null, "", into);
  const view = render(<App />);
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

/**
 * Presses a header menu's button, as a person does: the pointer comes over it first, which
 * fetches the menu, and the press lands on the button that is there then. `user.click` keeps
 * the element it was given, so a menu arriving between its hover and its press would take
 * the press on the plain button it replaced, which no browser does.
 */
export async function openMenu(person: ReturnType<typeof userEvent.setup>, name: string): Promise<void> {
  const button = () => screen.getByRole("button", { name });
  await person.hover(button());
  await waitFor(() => expect(button()).toHaveAttribute("data-state"));
  await person.click(button());
}

export { act, screen, waitFor };
