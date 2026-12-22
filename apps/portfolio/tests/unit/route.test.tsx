import { act, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

/** The module remembers whether the visitor has navigated, so each test loads its own copy. */
async function renderAt(hash: string) {
  vi.resetModules();
  window.history.replaceState(null, "", `/${hash}`);
  const { Section } = await import("@/components/Section");
  render(
    <>
      <Section id="home">Home view</Section>
      <Section id="contact">Contact view</Section>
    </>,
  );
}

const go = (hash: string) =>
  act(() => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });

describe("sectionFromHash", () => {
  it.each([
    ["", "home"],
    ["#", "home"],
    ["#contact", "contact"],
    ["#apps/dev-tools", "apps"],
    ["#nowhere", "home"],
    ["#Contact", "home"],
  ])("reads %j as %s", async (hash, section) => {
    const { sectionFromHash } = await import("@/app/route");
    expect(sectionFromHash(hash)).toBe(section);
  });
});

describe("Section", () => {
  it("shows Home without the landing class", async () => {
    await renderAt("");
    expect(screen.getByText("Home view")).toHaveAttribute("class", "active");
    expect(screen.getByText("Contact view")).not.toHaveAttribute("class");
  });

  it("does not animate the section a visitor lands on, only later ones", async () => {
    await renderAt("#contact");
    expect(screen.getByText("Contact view")).toHaveAttribute("class", "active is-boot-target");
    go("#home");
    expect(screen.getByText("Home view")).toHaveAttribute("class", "active");
    expect(screen.getByText("Contact view")).not.toHaveAttribute("class");
    go("#contact");
    expect(screen.getByText("Contact view")).toHaveAttribute("class", "active");
  });
});
