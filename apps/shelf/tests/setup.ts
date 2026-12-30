import "@testing-library/jest-dom/vitest";
import { cleanup } from "@testing-library/react";
import { webcrypto } from "node:crypto";
import { afterEach, beforeEach, vi } from "vitest";
import { PageWorker } from "./page-worker.ts";

beforeEach(() => {
  vi.stubGlobal("Worker", PageWorker);
  window.matchMedia = ((query: string) => ({
    media: query,
    matches: false,
    addEventListener() {},
    removeEventListener() {},
  })) as unknown as typeof window.matchMedia;
  window.scrollTo = window.scrollBy = () => {};
  // jsdom has none of these.
  Object.defineProperty(globalThis, "crypto", { value: webcrypto, configurable: true });
  Blob.prototype.arrayBuffer ??= function () {
    return new Promise((resolve) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.readAsArrayBuffer(this);
    });
  };
  Blob.prototype.text ??= async function () {
    return new TextDecoder().decode(await this.arrayBuffer());
  };
  HTMLDialogElement.prototype.showModal = function () {
    this.open = true;
    this.querySelector<HTMLElement>("button, input, a[href]")?.focus();
  };
  HTMLDialogElement.prototype.close = function () {
    this.open = false;
    this.dispatchEvent(new Event("close"));
  };
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  localStorage.clear();
  window.history.replaceState(null, "", "/cron");
  delete document.documentElement.dataset.theme;
});
