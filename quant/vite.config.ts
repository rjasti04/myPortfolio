import { fileURLToPath, URL } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig, type Plugin } from "vite";

const DEV_LOOPBACK = " http://localhost:8000 http://127.0.0.1:8000";

function cspLoopbackPlugin(isDev: boolean): Plugin {
  return {
    name: "quant-csp-loopback",
    transformIndexHtml(html) {
      if (!isDev) {
        return html;
      }
      // Dev-only: allow Vite dev HMR websockets and local FastAPI on :8000.
      // Production dist/index.html ships strict 'self' + first-party API origins only.
      return html.replace(
        /connect-src ([^;]+);/,
        (_match, sources: string) =>
          `connect-src ${sources}${DEV_LOOPBACK} ws://localhost:5173 ws://127.0.0.1:5173;`
      );
    },
  };
}

export default defineConfig(({ command }) => ({
  base: "/quant/",
  plugins: [react(), tailwindcss(), cspLoopbackPlugin(command === "serve")],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "react-style-singleton": fileURLToPath(
        new URL("./src/lib/csp-style-singleton.ts", import.meta.url)
      ),
    },
  },
  server: {
    port: 5173,
    strictPort: true,
    proxy: {
      "/api": {
        target: "http://127.0.0.1:8000",
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/api/, ""),
      },
    },
  },
  build: {
    outDir: "dist",
    sourcemap: true,
    target: "es2022",
    // Keep every font/asset as a hashed file under assets/ so strict `font-src 'self'` never sees data: URIs.
    assetsInlineLimit: 0,
    rollupOptions: {
      output: {
        entryFileNames: "assets/[name]-[hash:8].js",
        chunkFileNames: "assets/[name]-[hash:8].js",
        assetFileNames: "assets/[name]-[hash:8][extname]",
        manualChunks(id) {
          if (id.includes("node_modules/echarts") || id.includes("node_modules/zrender")) {
            return "charts-echarts";
          }
          if (id.includes("node_modules/@tanstack/react-table")) {
            return "vendor-table";
          }
          if (id.includes("node_modules/@tanstack/react-query")) {
            return "vendor-query";
          }
          if (
            id.includes("node_modules/react/") ||
            id.includes("node_modules/react-dom/") ||
            id.includes("node_modules/react-router") ||
            id.includes("node_modules/scheduler/")
          ) {
            return "vendor-react";
          }
          return undefined;
        },
      },
    },
  },
}));
