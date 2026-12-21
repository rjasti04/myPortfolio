import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import {
  PreferencesProvider,
  QUANT_DENSITY_KEY,
  QUANT_SIDEBAR_MODE_KEY,
  QUANT_THEME_KEY,
  usePreferences,
} from "@/lib/theme";

function ThemeProbe() {
  const { theme, toggleTheme, density, toggleDensity, sidebarMode, setSidebarMode } =
    usePreferences();
  return (
    <div>
      <span data-testid="theme">{theme}</span>
      <span data-testid="density">{density}</span>
      <span data-testid="sidebar-mode">{sidebarMode}</span>
      <button type="button" onClick={toggleTheme}>
        Toggle theme
      </button>
      <button type="button" onClick={toggleDensity}>
        Toggle density
      </button>
      <button type="button" onClick={() => setSidebarMode("expanded")}>
        Mode expanded
      </button>
      <button type="button" onClick={() => setSidebarMode("collapsed")}>
        Mode collapsed
      </button>
      <button type="button" onClick={() => setSidebarMode("hover")}>
        Mode hover
      </button>
    </div>
  );
}

describe("Quant independent theme & density preferences (R7)", () => {
  beforeEach(() => {
    window.localStorage.clear();
    document.documentElement.removeAttribute("data-quant-theme");
    document.body.className = "";
    const existingMeta = document.querySelector('meta[name="theme-color"]');
    if (!existingMeta) {
      const meta = document.createElement("meta");
      meta.name = "theme-color";
      meta.content = "#090D16";
      document.head.appendChild(meta);
    }
  });

  it("defaults to dark theme and persists independent light toggle without touching body.dark-theme", async () => {
    const user = userEvent.setup();
    render(
      <PreferencesProvider>
        <ThemeProbe />
      </PreferencesProvider>
    );

    expect(screen.getByTestId("theme")).toHaveTextContent("dark");
    expect(document.documentElement.getAttribute("data-quant-theme")).toBe("dark");
    expect(document.body.classList.contains("dark-theme")).toBe(false);

    await user.click(screen.getByRole("button", { name: "Toggle theme" }));

    expect(screen.getByTestId("theme")).toHaveTextContent("light");
    expect(document.documentElement.getAttribute("data-quant-theme")).toBe("light");
    expect(window.localStorage.getItem(QUANT_THEME_KEY)).toBe("light");
    expect(document.querySelector('meta[name="theme-color"]')?.getAttribute("content")).toBe(
      "#F8FAFC"
    );
    expect(document.body.classList.contains("dark-theme")).toBe(false);
  });

  it("persists table density preference independently", async () => {
    const user = userEvent.setup();
    render(
      <PreferencesProvider>
        <ThemeProbe />
      </PreferencesProvider>
    );

    expect(screen.getByTestId("density")).toHaveTextContent("comfortable");
    await user.click(screen.getByRole("button", { name: "Toggle density" }));
    expect(screen.getByTestId("density")).toHaveTextContent("compact");
    expect(window.localStorage.getItem(QUANT_DENSITY_KEY)).toBe("compact");
  });

  it("defaults desktop sidebar mode to Expand on hover and persists Expanded/Collapsed/Hover modes (R3)", async () => {
    const user = userEvent.setup();
    render(
      <PreferencesProvider>
        <ThemeProbe />
      </PreferencesProvider>
    );

    expect(screen.getByTestId("sidebar-mode")).toHaveTextContent("hover");

    await user.click(screen.getByRole("button", { name: "Mode expanded" }));
    expect(screen.getByTestId("sidebar-mode")).toHaveTextContent("expanded");
    expect(window.localStorage.getItem(QUANT_SIDEBAR_MODE_KEY)).toBe("expanded");

    await user.click(screen.getByRole("button", { name: "Mode collapsed" }));
    expect(screen.getByTestId("sidebar-mode")).toHaveTextContent("collapsed");
    expect(window.localStorage.getItem(QUANT_SIDEBAR_MODE_KEY)).toBe("collapsed");

    await user.click(screen.getByRole("button", { name: "Mode hover" }));
    expect(screen.getByTestId("sidebar-mode")).toHaveTextContent("hover");
    expect(window.localStorage.getItem(QUANT_SIDEBAR_MODE_KEY)).toBe("hover");
  });
});
