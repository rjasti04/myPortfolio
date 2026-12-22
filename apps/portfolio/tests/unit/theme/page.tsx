import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, vi } from "vitest";
import { Header } from "@/app/Header";
import { closePanel } from "@/app/panels";
import Toasts from "@/app/Toasts";
import { tryColors } from "@/lib/theme/palette";
import { HomeSection } from "@/sections/home/HomeSection";

/** The parts of the page that change its theme, and what they are tested with. */

export const SITE = {
  mode: "dark",
  primary: "#0EA5E9",
  secondary: "#A855F7",
  accent: "#F59E0B",
  updated_at: "2026-11-01",
};
export const MATRIX = { primary: "#03A062", secondary: "#10B981", accent: "#14B8A6" };

export const painted = (name = "--accent-fill"): string => document.body.style.getPropertyValue(name);

export const answer = (body: unknown, status = 200) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status }));

export const themeToggle = (): Promise<HTMLElement> => screen.findByRole("button", { name: /^Theme: / });

export async function renderPage() {
  render(
    <>
      <Header />
      <HomeSection />
      <Toasts />
    </>,
  );
  await screen.findByRole("button", { name: "Customize theme" });
  await themeToggle();
  return userEvent.setup();
}

/** What the page keeps outside its components. */
export function resetThemeAroundEachTest(): void {
  beforeEach(() => {
    document.head.innerHTML = '<meta name="theme-color" content="#D88D31"><meta name="color-scheme" content="light">';
    document.body.removeAttribute("style");
    vi.stubGlobal("fetch", answer({ theme: null }));
  });
  afterEach(() => {
    act(closePanel);
    tryColors(null);
    vi.unstubAllGlobals();
  });
}
