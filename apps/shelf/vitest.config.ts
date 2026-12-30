import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import { alias } from "./vite.config.ts";

export default defineConfig({
  plugins: [react()],
  resolve: { alias },
  test: {
    globals: true,
    css: { modules: { classNameStrategy: "non-scoped" } },
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["tests/{unit,carry-over}/**/*.test.{ts,tsx}"],
          environment: "jsdom",
          environmentOptions: { jsdom: { url: "https://rjasti.com/cron" } },
          setupFiles: ["./tests/setup.ts"],
          testTimeout: 15_000,
        },
      },
      {
        // Reads dist/, so it runs after `npm run build`.
        extends: true,
        test: { name: "built", include: ["tests/built/**/*.test.ts"], environment: "node" },
      },
    ],
  },
});
