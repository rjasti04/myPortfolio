import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { quantSend, isDeniedResult } from "@/api/client";
import { API_MESSAGES, READINESS_MESSAGES, issueSentence } from "@/api/messages";
import { jsonResponse, makeJwt } from "./fixtures";

describe("Quant API client & error message mapping (R9)", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.localStorage.setItem("rj_access_token", makeJwt());
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("maps every readiness and coded refusal to a human sentence (never raw JSON)", async () => {
    for (const [code, sentence] of Object.entries(READINESS_MESSAGES)) {
      expect(sentence.length).toBeGreaterThan(10);
      expect(API_MESSAGES[code]).toBe(sentence);
    }

    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      jsonResponse({ detail: "preregistration_locked" }, 409)
    );
    const res = await quantSend("/deployments/1/preregistration", { method: "PUT", json: {} });
    expect(res.ok).toBe(false);
    expect(res.code).toBe("preregistration_locked");
    expect(res.message).toContain("pre-registered");
    expect(res.message).not.toContain("{");
  });

  it("parses structured ticker_validation_failed issues into readable sentences", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValueOnce(
      jsonResponse(
        {
          detail: {
            code: "ticker_validation_failed",
            issues: [{ code: "leveraged_or_inverse", level: "refuse", ticker: "TQQQ", message: "refused" }],
          },
        },
        422
      )
    );
    const res = await quantSend("/tickers/validate", { method: "POST", json: {} });
    expect(res.ok).toBe(false);
    expect(res.code).toBe("ticker_validation_failed");
    expect(res.issues).toHaveLength(1);
    expect(issueSentence(res.issues[0])).toBe(
      "TQQQ is a leveraged or inverse fund (from a curated list, which is not exhaustive)."
    );
  });

  it("distinguishes step_up_required and totp_required_for_step_up from access denial", () => {
    expect(isDeniedResult({ status: 403, code: "step_up_required" })).toBe(false);
    expect(isDeniedResult({ status: 403, code: "totp_required_for_step_up" })).toBe(false);
    expect(isDeniedResult({ status: 403, code: "not_permitted" })).toBe(true);
    expect(isDeniedResult({ status: 401, code: null })).toBe(true);
  });
});
