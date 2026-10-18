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
      includeAssets: ["icon.svg", "icon-maskable.svg", "apple-touch-icon.png"],
      manifest: {
        name: "Worthnook",
        short_name: "Worthnook",
        description: "Your household budget, on your own server.",
        id: "/app/",
        start_url: "/app/?source=pwa",
        scope: "/app/",
        display: "standalone",
        background_color: "#fdfcfb",
        theme_color: "#fdfcfb",
        categories: ["finance", "productivity"],
        icons: [
          { src: "/app/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
          { src: "/app/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
          { src: "/app/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
          { src: "/app/icon.svg", sizes: "any", type: "image/svg+xml", purpose: "any" },
        ],
        shortcuts: [
          { name: "Log expense", short_name: "Log", url: "/app/transactions?log=1", icons: [{ src: "/app/icon-192.png", sizes: "192x192", type: "image/png" }] },
          { name: "Plan", url: "/app/budget" },
          { name: "Activity", url: "/app/transactions" },
        ],
        screenshots: [
          { src: "/app/screenshots/overview-wide.webp", sizes: "1440x900", type: "image/webp", form_factor: "wide", label: "Overview: what is left this month" },
          { src: "/app/screenshots/plan-wide.webp", sizes: "1440x900", type: "image/webp", form_factor: "wide", label: "Plan: give every rupee a job" },
          { src: "/app/screenshots/activity-narrow.webp", sizes: "804x1748", type: "image/webp", form_factor: "narrow", label: "Activity on a phone" },
          { src: "/app/screenshots/plan-narrow.webp", sizes: "804x1748", type: "image/webp", form_factor: "narrow", label: "Plan on a phone" },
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
