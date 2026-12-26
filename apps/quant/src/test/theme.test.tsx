import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it } from "vitest";
import { PreferencesProvider, QUANT_DENSITY_KEY, QUANT_THEME_KEY, usePreferences } from "@/lib/theme";

function ThemeProbe() {
  const { theme, toggleTheme, density, toggleDensity } = usePreferences();
  return (
    <div>
      <span data-testid="theme">{theme}</span>
      <span data-testid="density">{density}</span>
      <button type="button" onClick={toggleTheme}>
        Toggle theme
      </button>
      <button type="button" onClick={toggleDensity}>
        Toggle density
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
      meta.content = "#0C1424";
      document.head.appendChild(meta);
    }
  });

  it("defaults to dark theme and persists independent light toggle without touching body.dark-theme", async () => {
    const user = userEvent.setup();
    render(
      <PreferencesProvider>
        <ThemeProbe />
      </PreferencesProvider>,
    );

    expect(screen.getByTestId("theme")).toHaveTextContent("dark");
    expect(document.documentElement.getAttribute("data-quant-theme")).toBe("dark");
    expect(document.querySelector('meta[name="theme-color"]')?.getAttribute("content")).toBe("#0C1424");
    expect(document.body.classList.contains("dark-theme")).toBe(false);

    await user.click(screen.getByRole("button", { name: "Toggle theme" }));

    expect(screen.getByTestId("theme")).toHaveTextContent("light");
    expect(document.documentElement.getAttribute("data-quant-theme")).toBe("light");
    expect(window.localStorage.getItem(QUANT_THEME_KEY)).toBe("light");
    expect(document.querySelector('meta[name="theme-color"]')?.getAttribute("content")).toBe("#F2F5FA");
    expect(document.body.classList.contains("dark-theme")).toBe(false);
  });

  it("persists table density preference independently", async () => {
    const user = userEvent.setup();
    render(
      <PreferencesProvider>
        <ThemeProbe />
      </PreferencesProvider>,
    );

    expect(screen.getByTestId("density")).toHaveTextContent("comfortable");
    await user.click(screen.getByRole("button", { name: "Toggle density" }));
    expect(screen.getByTestId("density")).toHaveTextContent("compact");
    expect(window.localStorage.getItem(QUANT_DENSITY_KEY)).toBe("compact");
  });
});
