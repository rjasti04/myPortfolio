import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  AUTH_TOKEN_KEY,
  REFRESH_TOKEN_KEY,
  authenticatedFetch,
  getAuthToken,
  getRefreshToken,
  isRejectedResponse,
  isTwoFactorCode,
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
    const newAccess = makeJwt("fresh");
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValueOnce(jsonResponse({ detail: "expired" }, 401))
      .mockResolvedValueOnce(
        jsonResponse({ access_token: newAccess, refresh_token: "refresh-2" }, 200)
      )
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
