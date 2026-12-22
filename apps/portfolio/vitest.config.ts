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
    projects: [
      {
        extends: true,
        test: {
          name: "unit",
          include: ["tests/unit/**/*.test.{ts,tsx}"],
          environment: "jsdom",
          environmentOptions: { jsdom: { url: "http://localhost:4174/" } },
          setupFiles: ["./tests/unit/setup.ts"],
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
