import { fileURLToPath, URL } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export const alias = {
  "@": here("./src"),
  "@shared": here("../../shared"),
  // Radix's menu can add a <style> element, which the page's policy refuses.
  "react-style-singleton": here("./src/lib/no-style-element.ts"),
};

/** `@shared` leads out of this folder. */
export const fs = { allow: [here("../..")] };

/**
 * The dev server needs inline scripts, inline styles and a websocket, which the
 * page's policy refuses. The built page is the one that is served and tested.
 */
function noPolicyInDev(): Plugin {
  return {
    name: "admin-no-policy-in-dev",
    apply: "serve",
    transformIndexHtml: (html) => html.replace(/<meta\s+http-equiv="Content-Security-Policy"[\s\S]*?>/, ""),
  };
}

export default defineConfig({
  base: "/admin/",
  plugins: [react(), tailwindcss(), noPolicyInDev()],
  resolve: { alias },
  server: { port: 5176, strictPort: true, fs },
  build: {
    outDir: "dist",
    sourcemap: true,
    // dist/.vite/manifest.json: which file each tab became, for scripts/check-budget.mjs.
    // It names only files the page already serves.
    manifest: true,
    target: "es2022",
    modulePreload: { polyfill: false },
    // Every asset stays a file: `font-src 'self'` refuses a data: URI.
    assetsInlineLimit: 0,
    rollupOptions: {
      output: {
        // .htaccess caches names that end in an eight-character hash.
        entryFileNames: "assets/[name]-[hash:8].js",
        chunkFileNames: "assets/[name]-[hash:8].js",
        assetFileNames: "assets/[name]-[hash:8][extname]",
        // React changes far less often than the app, so it keeps its own file.
        manualChunks: (id) =>
          /node_modules\/(react|react-dom|react-router|react-router-dom|scheduler|@tanstack)\//.test(id)
            ? "vendor"
            : undefined,
      },
    },
  },
});
