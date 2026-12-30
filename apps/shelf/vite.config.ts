import { readdirSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const here = (path: string) => fileURLToPath(new URL(path, import.meta.url));

export const alias = { "@": here("./src") };

/** One HTML file per app, at the root of this folder: `/cron` is served from `cron.html`. */
const pages = readdirSync(here("."))
  .filter((name) => name.endsWith(".html"))
  .map(here);

/**
 * The dev server needs inline scripts and a websocket, which the pages' policy
 * refuses. The built page is the one that is served and tested.
 */
function noPolicyInDev(): Plugin {
  return {
    name: "shelf-no-policy-in-dev",
    apply: "serve",
    transformIndexHtml: (html) => html.replace(/<meta\s+http-equiv="Content-Security-Policy"[\s\S]*?>/, ""),
  };
}

export default defineConfig(({ isSsrBuild }) => ({
  // The pages sit beside the portfolio's, so their addresses do not change.
  base: "/",
  appType: "mpa",
  plugins: [react(), noPolicyInDev()],
  resolve: { alias },
  server: { port: 5177, strictPort: true },
  // A browser hands a page's worker to an offline worker only when the worker's own address
  // is in its scope. So one for `/cron` is `/cron-*.js`, not in /shelf/: name its file that way.
  worker: { format: "es", rollupOptions: { output: { entryFileNames: "[name]-[hash:8].js" } } },
  build: {
    outDir: "dist",
    // Every other file is under /shelf/, so none can meet one of the portfolio's. The release step checks.
    assetsDir: "shelf",
    copyPublicDir: !isSsrBuild,
    sourcemap: !isSsrBuild,
    target: "es2022",
    modulePreload: { polyfill: false },
    // Every asset stays a file: `font-src 'self'` refuses a data: address.
    assetsInlineLimit: 0,
    rollupOptions: isSsrBuild
      ? {}
      : {
          input: pages,
          output: {
            // .htaccess caches names that end in an eight-character hash.
            entryFileNames: "shelf/[name]-[hash:8].js",
            chunkFileNames: "shelf/[name]-[hash:8].js",
            assetFileNames: "shelf/[name]-[hash:8][extname]",
            // React changes far less often than the apps, so it keeps its own file.
            manualChunks: (id) =>
              /node_modules\/(react|react-dom|scheduler)\//.test(id)
                ? "react"
                : /\/src\/shell\//.test(id)
                  ? "shell"
                  : undefined,
          },
        },
  },
}));
