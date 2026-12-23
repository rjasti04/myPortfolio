import { fileURLToPath, URL } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";
import resume from "../../content/resume.json" with { type: "json" };
import { structuredData } from "./src/lib/structured-data.ts";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export const alias = {
  "@": here("./src"),
  "@shared": here("../../shared"),
  // Stylesheets, fonts and images only, until the cutover moves them here
  // (docs/MIGRATION.md). `check:boundaries` refuses a script import.
  "@site": here("../../frontend"),
  "@content": here("../../content"),
};

/** The aliases above lead out of this folder. */
export const fs = { allow: [here("../..")] };

/** Writes the JSON-LD block from content/resume.json, as the live page does. */
function jsonLd(): Plugin {
  return {
    name: "portfolio-json-ld",
    transformIndexHtml: () => [
      {
        tag: "script",
        attrs: { type: "application/ld+json" },
        children: JSON.stringify(structuredData(resume)).replaceAll("<", "\\u003c"),
        injectTo: "head",
      },
    ],
  };
}

/**
 * The dev server needs inline scripts, inline styles and a websocket, which the
 * page's policy refuses. The built page is the one that is served and tested.
 */
function noPolicyInDev(): Plugin {
  return {
    name: "portfolio-no-policy-in-dev",
    apply: "serve",
    transformIndexHtml: (html) => html.replace(/<meta http-equiv="Content-Security-Policy"[\s\S]*?>/, ""),
  };
}

export default defineConfig(({ isSsrBuild }) => ({
  base: "/",
  plugins: [react(), jsonLd(), noPolicyInDev()],
  resolve: { alias },
  server: { port: 5174, strictPort: true, fs },
  build: {
    outDir: "dist",
    sourcemap: true,
    target: "es2022",
    modulePreload: { polyfill: false },
    copyPublicDir: !isSsrBuild,
    // For scripts/finish-build.mjs, which removes it.
    manifest: !isSsrBuild,
    // Every asset stays a file: `font-src 'self'` refuses a data: URI.
    assetsInlineLimit: 0,
    rollupOptions: {
      output: {
        // .htaccess caches assets/ names that end in an eight-character hash.
        entryFileNames: isSsrBuild ? "[name].js" : "assets/[name]-[hash:8].js",
        chunkFileNames: "assets/[name]-[hash:8].js",
        assetFileNames: "assets/[name]-[hash:8][extname]",
      },
    },
  },
}));
