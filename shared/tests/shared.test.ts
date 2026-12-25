import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { beforeEach, test } from "node:test";
import { apiBase, apiReady, resetApiBase, resolveApiBase } from "../api-client/base.ts";
import { errorMessageFor, getErrorMessage } from "../api-client/errors.ts";
import { holds, holdsAny, PERMISSIONS, permissionsOf } from "../auth/permissions.ts";
import { readTokenClaim } from "../auth/tokens.ts";
import { debounce, throttle } from "../utils/timing.ts";
import { answer, installBrowser, installFetch } from "./browser.ts";

const ROOT = new URL("../../", import.meta.url);
const read = (path: string) => readFileSync(new URL(path, ROOT), "utf8");

beforeEach(() => {
  installBrowser();
  resetApiBase();
});

test("the API address follows the page's own address", () => {
  const at = (url: string) => resolveApiBase(new URL(url) as unknown as Location);
  assert.equal(at("https://rjasti.com/"), "https://rjasti.com/api");
  assert.equal(at("https://www.rjasti.com/"), "https://www.rjasti.com/api");
  assert.equal(at("https://staging.rjasti.com/"), "https://staging-api.rjasti.com/api");
  assert.equal(at("http://localhost:4174/"), "http://localhost:8000");
  assert.equal(at("http://127.0.0.1:4174/"), "http://localhost:8000");
  assert.equal(resolveApiBase(), "https://rjasti.com/api");
});

test("only a local page probes, and falls back to production", async (t) => {
  t.mock.method(console, "warn", () => {});
  const sent = installFetch(() => answer(503));
  await apiReady();
  assert.equal(sent.length, 0);

  installBrowser("http://localhost:4174/");
  resetApiBase();
  await Promise.all([apiReady(), apiReady()]);
  assert.deepEqual(
    sent.map((request) => request.url),
    ["http://localhost:8000/health"],
  );
  assert.equal(apiBase(), "https://rjasti.com/api");
});

test("error text comes from the server, never from the engine", () => {
  assert.equal(getErrorMessage({ detail: "Nope" }, "Fallback"), "Nope");
  assert.equal(getErrorMessage({ detail: [{ msg: "Too short" }, "Bad"] }, "Fallback"), "Too short, Bad");
  assert.equal(getErrorMessage({ detail: [{ type: "x" }] }, "Fallback"), '{"type":"x"}');
  for (const body of [null, undefined, "text", {}, { detail: null }, { detail: 4 }]) {
    assert.equal(getErrorMessage(body, "Fallback"), "Fallback");
  }
  for (const text of ["Failed to fetch", "NetworkError when attempting to fetch resource.", "Load failed"]) {
    assert.match(errorMessageFor(new TypeError(text), "Fallback"), /Couldn't reach the server/);
  }
  assert.equal(errorMessageFor(new Error("Nope"), "Fallback"), "Nope");
  assert.equal(errorMessageFor("thrown string", "Fallback"), "Fallback");
});

test("a token claim is read safely from anything", () => {
  const token = (claims: unknown) => `h.${Buffer.from(JSON.stringify(claims)).toString("base64url")}.s`;
  assert.equal(readTokenClaim(token({ sub: "user-1" }), "sub"), "user-1");
  for (const value of [null, undefined, 4, "", "x", "a.b.c", token({}), token({ sub: 4 }), token(null)]) {
    assert.equal(readTokenClaim(value, "sub"), null);
  }
});

test("permissions follow the role, in the API's order", () => {
  assert.deepEqual(permissionsOf({ role: "admin", permissions: [] }), [...PERMISSIONS]);
  assert.deepEqual(permissionsOf({ role: "superuser", permissions: ["quant", "hunter", "made_up"] }), [
    "hunter",
    "quant",
  ]);
  assert.deepEqual(permissionsOf({ role: "user", permissions: ["hunter"] }), []);
  assert.equal(holds(null, "hunter"), false);
  assert.equal(holdsAny({ role: "superuser", permissions: ["quant"] }, ["hunter", "quant"]), true);
});

test("debounce runs last, throttle runs first", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout", "Date"], now: 1_000 });
  const calls: string[] = [];
  const late = debounce((value: string) => calls.push(value), 100);
  late("a");
  t.mock.timers.tick(60);
  late("b");
  t.mock.timers.tick(100);
  assert.deepEqual(calls, ["b"]);

  const early = throttle((value: string) => calls.push(value), 100);
  early("c");
  early("d");
  t.mock.timers.tick(100);
  early("e");
  assert.deepEqual(calls, ["b", "c", "e"]);
});

test("the session contract matches the live site and Quant", () => {
  const live = read("frontend/js/auth.js");
  const quant = read("apps/quant/src/api/auth.ts") + read("apps/quant/src/api/client.ts");
  for (const value of ["rj_access_token", "rj_refresh_token", "rj-auth-refresh"]) {
    assert.ok(live.includes(`"${value}"`), `frontend: ${value}`);
    assert.ok(quant.includes(`"${value}"`), `quant: ${value}`);
  }
  assert.ok(live.includes('new Event("auth-changed")'));
});

test("the permission list matches the server's", () => {
  const values = [...read("server/auth/permissions.py").matchAll(/^ {4}[A-Z_]+ = "([a-z_]+)"$/gm)].map((m) => m[1]);
  assert.deepEqual(values, [...PERMISSIONS]);
});

test("shared/ imports nothing but itself", () => {
  for (const folder of ["api-client", "auth", "types", "utils"]) {
    for (const file of readdirSync(new URL(`shared/${folder}/`, ROOT))) {
      const source = read(`shared/${folder}/${file}`);
      const imports = [...source.matchAll(/\bfrom\s+"([^"]+)"|\bimport\(\s*"([^"]+)"/g)].map((m) => m[1] ?? m[2]);
      for (const path of imports) {
        assert.match(path!, /^(\.|\.\.\/(api-client|auth|types|utils))\/[a-z-]+\.ts$/, `${folder}/${file}: ${path}`);
      }
    }
  }
});
