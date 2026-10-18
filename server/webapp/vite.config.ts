import { fileURLToPath, URL } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

// In dev, Vite proxies /api/* to the local server so the SPA talks to the real API without CORS.
export default defineConfig({
  base: "/app/",
  plugins: [
    react(),
    tailwindcss(),
    VitePWA({
      registerType: "autoUpdate",
      includeAssets: ["icon.svg", "icon-maskable.svg"],
      manifest: {
        name: "Worthnook",
        short_name: "Worthnook",
        description: "Self-hosted household expense tracker.",
        id: "/app/",
        start_url: "/app/?source=pwa",
        scope: "/app/",
        display: "standalone",
        background_color: "#f4f1ea",
        theme_color: "#f4f1ea",
        orientation: "portrait-primary",
        categories: ["finance", "productivity"],
        icons: [
          { src: "/app/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
          { src: "/app/icon-maskable.svg", sizes: "any", type: "image/svg+xml", purpose: "maskable" },
        ],
      },
      workbox: {
        // Precache the built shell, network-first for API.
        navigateFallback: "/app/index.html",
        navigateFallbackDenylist: [/^\/api\//, /^\/docs(?:\/|$)/],
        globPatterns: ["**/*.{js,css,html,svg,woff2}"],
      },
      devOptions: { enabled: false },
    }),
  ],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  server: {
    port: 5173,
    proxy: {
      "/api": {
        target: process.env.WORTHNOOK_API_URL ?? "http://localhost:8787",
        changeOrigin: true,
      },
    },
  },
});
