// The refresh contract every page on the origin shares. The server rotates
// refresh tokens, so spending one twice signs somebody out.
import assert from "node:assert/strict";
import { beforeEach, test } from "node:test";
import { apiBase, resetApiBase } from "../api-client/base.ts";
import { authenticatedFetch, isCredentialRejection, isRejectedResponse } from "../auth/session.ts";
import { clearTokens, setTokens } from "../auth/tokens.ts";
import { answer, installBrowser, installFetch, type SentRequest } from "./browser.ts";

const API = "https://rjasti.com/api";
const isRefresh = (request: SentRequest) => request.url === `${API}/auth/refresh`;
const bearer = (request: SentRequest) => request.headers.Authorization;

let browser: ReturnType<typeof installBrowser>;

beforeEach((t) => {
  browser = installBrowser();
  resetApiBase();
  localStorage.setItem("rj_access_token", "expired");
  localStorage.setItem("rj_refresh_token", "refresh-0");
  // A dropped refresh is logged on purpose.
  if ("mock" in t) t.mock.method(console, "error", () => {});
});

/** The rotating refresh endpoint, and a protected one that refuses "expired". */
function rotatingServer() {
  const spent = new Set<unknown>();
  return (request: SentRequest) => {
    if (!isRefresh(request)) return answer(bearer(request) === "Bearer expired" ? 401 : 200);
    const presented = request.body?.refresh_token;
    if (spent.has(presented)) return answer(401);
    spent.add(presented);
    return answer(200, { access_token: `access-${spent.size}`, refresh_token: `refresh-${spent.size}` });
  };
}

test("concurrent 401s share one refresh", async () => {
  const sent = installFetch(rotatingServer());

  const paths = ["/chat/history", "/auth/me", "/auth/sessions"];
  const responses = await Promise.all(paths.map((path) => authenticatedFetch(path)));

  assert.equal(sent.filter(isRefresh).length, 1);
  assert.deepEqual(
    responses.map((response) => response.status),
    [200, 200, 200],
  );
  assert.equal(localStorage.getItem("rj_refresh_token"), "refresh-1");
  assert.equal(browser.authChanges(), 0);
});

test("a later 401 starts a new refresh", async () => {
  const sent = installFetch(rotatingServer());

  await authenticatedFetch("/auth/me");
  localStorage.setItem("rj_access_token", "expired");
  await authenticatedFetch("/auth/me");

  assert.deepEqual(
    sent.filter(isRefresh).map((request) => request.body?.refresh_token),
    ["refresh-0", "refresh-1"],
  );
});

test("the retry keeps the request and changes only the bearer", async () => {
  const sent = installFetch(rotatingServer());

  await authenticatedFetch("/auth/username", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ username: "rj" }),
  });

  const [first, , retry] = sent;
  assert.deepEqual(retry, { ...first, headers: { ...first?.headers, Authorization: "Bearer access-1" } });
});

for (const status of [401, 403]) {
  test(`a ${status} on refresh signs out once`, async () => {
    const sent = installFetch((request) => answer(isRefresh(request) ? status : 401));

    const responses = await Promise.all([authenticatedFetch("/a"), authenticatedFetch("/b")]);

    assert.equal(sent.filter(isRefresh).length, 1);
    assert.equal(localStorage.getItem("rj_access_token"), null);
    assert.equal(localStorage.getItem("rj_refresh_token"), null);
    assert.ok(responses.every(isRejectedResponse));
  });
}

for (const status of [408, 429, 500, 502, 503]) {
  test(`a ${status} on refresh keeps the session`, async () => {
    installFetch((request) => answer(isRefresh(request) ? status : 401));

    const response = await authenticatedFetch("/auth/me");

    assert.equal(response.status, 401);
    assert.equal(isRejectedResponse(response), false);
    assert.equal(localStorage.getItem("rj_refresh_token"), "refresh-0");
    assert.equal(browser.authChanges(), 0);
  });
}

test("a dropped connection during refresh keeps the session", async () => {
  installFetch((request) => {
    if (isRefresh(request)) throw new TypeError("Failed to fetch");
    return answer(401);
  });

  const response = await authenticatedFetch("/auth/me");

  assert.equal(isRejectedResponse(response), false);
  assert.equal(localStorage.getItem("rj_refresh_token"), "refresh-0");
});

test("a 401 with no stored token is returned without a refresh", async () => {
  localStorage.removeItem("rj_access_token");
  const sent = installFetch(() => answer(401));

  await authenticatedFetch("/auth/me");

  assert.equal(sent.length, 1);
  assert.equal(bearer(sent[0]!), undefined);
});

test("the bearer cannot be sent anywhere but the API", async () => {
  for (const page of ["https://rjasti.com/", "https://www.rjasti.com/", "http://localhost:4174/"]) {
    installBrowser(page);
    resetApiBase();
    localStorage.setItem("rj_access_token", "access");
    const sent = installFetch(() => answer(200));

    const outside = ["https://evil.example/x", "@evil.example/x", ".evil.example/x", "auth/me", ""];
    // On localhost the API has no prefix to climb out of.
    if (apiBase().endsWith("/api")) outside.push("/../x", "/%2e%2e/x", "/auth/../../x", "/..");
    for (const path of outside) {
      await assert.rejects(authenticatedFetch(path), /Not an API path/, path);
    }
    assert.equal(sent.length, 0);

    for (const path of ["//evil.example/x", "/\\evil.example/x", "/@evil.example/x"]) await authenticatedFetch(path);
    assert.ok(sent.every((request) => request.url.startsWith(`${apiBase()}/`)));
    assert.equal(sent.length, 3);
  }
});

for (const [event, leaves] of Object.entries({
  "somebody signed out": [null, null],
  "somebody else signed in": ["access-other", "refresh-other"],
})) {
  test(`a refresh does not undo that ${event} meanwhile`, async () => {
    const sent = installFetch((request) => {
      if (!isRefresh(request)) return answer(401);
      clearTokens();
      setTokens(...(leaves as [string | null, string | null]));
      return answer(200, { access_token: "access-1", refresh_token: "refresh-1" });
    });

    const response = await authenticatedFetch("/auth/me");

    assert.deepEqual([localStorage.getItem("rj_access_token"), localStorage.getItem("rj_refresh_token")], leaves);
    // The request was the old session's, so it is not sent again as anybody else.
    assert.deepEqual(
      sent.map((request) => request.url.replace(API, "")),
      ["/auth/me", "/auth/refresh", "/auth/logout"],
    );
    assert.deepEqual(sent[2]?.body, { refresh_token: "refresh-1" });
    assert.equal(sent[2]?.keepalive, true);
    assert.equal(isRejectedResponse(response), false);
  });
}

const jwt = (sub: string) => `h.${btoa(JSON.stringify({ sub }))}.s`;

test("a request made as one account is never repeated as another", async () => {
  setTokens(jwt("ann"), "refresh-ann");
  const sent = installFetch(() => {
    setTokens(jwt("ben"), "refresh-ben");
    return answer(401);
  });

  const response = await authenticatedFetch("/chat/history", { method: "DELETE" });

  assert.deepEqual(sent.map(bearer), [`Bearer ${jwt("ann")}`]);
  assert.equal(isRejectedResponse(response), false);
  assert.equal(localStorage.getItem("rj_refresh_token"), "refresh-ben");
});

test("a refused refresh does not wipe a sign-in that lands right after it", async () => {
  // Every gap between the refusal and the caller hearing of it is tried.
  for (let gap = 0; gap < 25; gap += 1) {
    setTokens(jwt("ann"), "refresh-ann");
    let refuse = (_: Response) => {};
    let refreshSent = () => {};
    const isSent = new Promise<void>((resolve) => (refreshSent = resolve));
    installFetch((request) => {
      if (!isRefresh(request)) return answer(401);
      refreshSent();
      return new Promise((resolve) => (refuse = resolve));
    });
    const pending = authenticatedFetch("/auth/me");
    await isSent;
    refuse(answer(401));
    for (let i = 0; i < gap; i += 1) await Promise.resolve();
    setTokens(jwt("ben"), "refresh-ben");
    await pending;

    assert.equal(localStorage.getItem("rj_refresh_token"), "refresh-ben", `wiped at gap ${gap}`);
  }
});

test("losing the race to another tab adopts its pair", async () => {
  const sent = installFetch((request) => {
    if (!isRefresh(request)) return answer(bearer(request) === "Bearer expired" ? 401 : 200);
    // The other tab spent the token first and stored what it got.
    localStorage.setItem("rj_access_token", "access-other");
    localStorage.setItem("rj_refresh_token", "refresh-other");
    return answer(401);
  });

  const response = await authenticatedFetch("/auth/me");

  assert.equal(response.status, 200);
  assert.equal(bearer(sent.at(-1)!), "Bearer access-other");
  assert.equal(localStorage.getItem("rj_refresh_token"), "refresh-other");
  assert.equal(browser.authChanges(), 0);
});

test("a rotation that lands while the request is out is adopted, not spent again", async () => {
  const sent = installFetch((request) => {
    if (bearer(request) !== "Bearer expired") return answer(200);
    localStorage.setItem("rj_access_token", "access-other");
    localStorage.setItem("rj_refresh_token", "refresh-other");
    return answer(401);
  });

  const response = await authenticatedFetch("/auth/me");

  assert.equal(response.status, 200);
  assert.equal(sent.filter(isRefresh).length, 0);
});

test("two tabs share one refresh under the lock the other pages use", async (t) => {
  // A second module instance over the same storage is what a second tab is.
  const secondInstance = "../auth/session.ts?tab=second";
  const otherTab = (await import(secondInstance)) as typeof import("../auth/session.ts");
  const names: string[] = [];
  let queue: Promise<unknown> = Promise.resolve();
  const locks = {
    request(name: string, run: () => Promise<unknown>) {
      names.push(name);
      const result = queue.then(run);
      queue = result.catch(() => {});
      return result;
    },
  };
  const original = Object.getOwnPropertyDescriptor(globalThis, "navigator")!;
  Object.defineProperty(globalThis, "navigator", { value: { locks }, configurable: true });
  t.after(() => Object.defineProperty(globalThis, "navigator", original));
  const sent = installFetch(rotatingServer());

  const responses = await Promise.all([authenticatedFetch("/auth/me"), otherTab.authenticatedFetch("/auth/me")]);

  assert.deepEqual(names, ["rj-auth-refresh", "rj-auth-refresh"]);
  assert.equal(sent.filter(isRefresh).length, 1);
  assert.deepEqual(
    responses.map((response) => response.status),
    [200, 200],
  );
});

test("only 401 and 403 refuse a credential", () => {
  assert.deepEqual([401, 403, 408, 429, 500, 502].filter(isCredentialRejection), [401, 403]);
});
