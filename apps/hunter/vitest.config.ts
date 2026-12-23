import react from "@vitejs/plugin-react";
import { defineConfig } from "vitest/config";
import { alias, fs } from "./vite.config.ts";

export default defineConfig({
  plugins: [react()],
  resolve: { alias },
  server: { fs },
  test: {
    globals: true,
    css: false,
    // Vitest serves from the root, whatever the build's base.
    env: { BASE_URL: "/hunter/" },
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["tests/unit/**/*.test.{ts,tsx}"],
          environment: "jsdom",
          environmentOptions: { jsdom: { url: "https://rjasti.com/hunter/" } },
          setupFiles: ["./tests/unit/setup.ts"],
          // Some walk through every page, which takes a busy machine longer than the usual 5 s.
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
