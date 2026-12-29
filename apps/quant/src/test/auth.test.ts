import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AUTH_TOKEN_KEY,
  REFRESH_TOKEN_KEY,
  authenticatedFetch,
  getAuthToken,
  getRefreshToken,
  isRejectedResponse,
  isTwoFactorCode,
  logoutSession,
  setTokens,
} from "@/api/auth";
import { jsonResponse, makeJwt } from "./fixtures";

describe("Quant auth token refresh & 2FA code validation (R9)", () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("validates 6-digit TOTP and 10-char Crockford base32 recovery codes", () => {
    expect(isTwoFactorCode("123456")).toBe(true);
    expect(isTwoFactorCode("ab12-cd34-ef")).toBe(true);
    expect(isTwoFactorCode("12345")).toBe(false);
    expect(isTwoFactorCode("invalid!")).toBe(false);
  });

  it("rotates tokens once on 401 and retries with the refreshed bearer token", async () => {
    setTokens(makeJwt("old"), "refresh-1");
    const newAccess = `${makeJwt("old")}-renewed`;
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse({ detail: "expired" }, 401))
      .mockResolvedValueOnce(jsonResponse({ access_token: newAccess, refresh_token: "refresh-2" }, 200))
      .mockResolvedValueOnce(jsonResponse({ ok: true }, 200));

    const res = await authenticatedFetch("http://localhost:5173/api/quant/overview");
    expect(res.ok).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(getAuthToken()).toBe(newAccess);
    expect(getRefreshToken()).toBe("refresh-2");
  });

  it("keeps tokens intact on transient 503 refresh failures and marks response non-rejected", async () => {
    setTokens(makeJwt("keep"), "refresh-keep");
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse({ detail: "expired" }, 401))
      .mockResolvedValueOnce(jsonResponse({ detail: "unavailable" }, 503));

    const res = await authenticatedFetch("http://localhost:5173/api/quant/overview");
    expect(res.status).toBe(401);
    expect(isRejectedResponse(res)).toBe(false);
    expect(window.localStorage.getItem(AUTH_TOKEN_KEY)).toBeTruthy();
    expect(window.localStorage.getItem(REFRESH_TOKEN_KEY)).toBe("refresh-keep");
  });

  it("clears tokens and emits quant-auth-changed when refresh endpoint rejects the refresh token with 401", async () => {
    setTokens(makeJwt("dead"), "refresh-dead");
    const onAuthChanged = vi.fn();
    window.addEventListener("quant-auth-changed", onAuthChanged);
    vi.spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse({ detail: "expired" }, 401))
      .mockResolvedValueOnce(jsonResponse({ detail: "revoked" }, 401));

    const res = await authenticatedFetch("http://localhost:5173/api/quant/overview");
    window.removeEventListener("quant-auth-changed", onAuthChanged);
    expect(res.status).toBe(401);
    expect(isRejectedResponse(res)).toBe(true);
    expect(getAuthToken()).toBeNull();
    expect(getRefreshToken()).toBeNull();
    expect(onAuthChanged).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["a sign-out", null],
    ["somebody else's sign-in", "refresh-other"],
  ])("does not undo %s that lands while a refresh is on its way, and ends the pair it got", async (_event, other) => {
    setTokens(makeJwt("old"), "refresh-1");
    const ended: unknown[] = [];
    let answerRefresh = (_: Response) => {};
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      if (String(input).endsWith("/auth/refresh")) return new Promise((resolve) => (answerRefresh = resolve));
      if (String(input).endsWith("/auth/logout")) {
        ended.push(JSON.parse(String(init?.body)).refresh_token);
        return jsonResponse({ message: "ok" }, 200);
      }
      return jsonResponse({ detail: "expired" }, 401);
    });

    const pending = authenticatedFetch("http://localhost:5173/api/quant/overview");
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    await logoutSession();
    const access = other && makeJwt("other");
    setTokens(access, other);
    answerRefresh(jsonResponse({ access_token: makeJwt("fresh"), refresh_token: "refresh-2" }, 200));
    const res = await pending;

    expect([getAuthToken(), getRefreshToken()]).toEqual([access, other]);
    expect(ended).toEqual(["refresh-1", "refresh-2"]);
    expect(isRejectedResponse(res)).toBe(false);
  });

  it("never repeats a request made as one account as another", async () => {
    setTokens(makeJwt("ann"), "refresh-ann");
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
      setTokens(makeJwt("ben"), "refresh-ben");
      return jsonResponse({ detail: "expired" }, 401);
    });

    const res = await authenticatedFetch("http://localhost:5173/api/quant/overview", { method: "POST" });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(isRejectedResponse(res)).toBe(false);
    expect(getRefreshToken()).toBe("refresh-ben");
  });

  it("does not wipe a sign-in that lands right after a refused refresh", async () => {
    // Every gap between the refusal and the caller hearing of it is tried.
    for (let gap = 0; gap < 25; gap += 1) {
      setTokens(makeJwt("ann"), "refresh-ann");
      let refuse = (_: Response) => {};
      let refreshSent = () => {};
      const isSent = new Promise<void>((resolve) => (refreshSent = resolve));
      vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
        if (!String(input).endsWith("/auth/refresh")) return jsonResponse({ detail: "expired" }, 401);
        refreshSent();
        return new Promise((resolve) => (refuse = resolve));
      });
      const pending = authenticatedFetch("http://localhost:5173/api/quant/overview");
      await isSent;
      refuse(jsonResponse({ detail: "revoked" }, 401));
      for (let i = 0; i < gap; i += 1) await Promise.resolve();
      setTokens(makeJwt("ben"), "refresh-ben");
      await pending;

      expect(getRefreshToken(), `wiped at gap ${gap}`).toBe("refresh-ben");
    }
  });

  it("does not spend a refresh token when the initial request had no access token", async () => {
    setTokens(null, "fresh-from-other-tab");
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse({ detail: "unauthorized" }, 401));

    const res = await authenticatedFetch("http://localhost:5173/api/quant/overview");
    expect(res.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(getRefreshToken()).toBe("fresh-from-other-tab");
  });
});
