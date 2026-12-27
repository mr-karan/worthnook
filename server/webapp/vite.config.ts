import { fileURLToPath, URL } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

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
        description: "Plan payday, preview a purchase and check what’s left for bills and savings.",
        id: "/app/",
        start_url: "/app/?source=pwa",
        scope: "/app/",
        display: "standalone",
        background_color: "#f7fbf7",
        theme_color: "#f7fbf7",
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
          { src: "/app/screenshots/plan-wide.png", sizes: "1440x960", type: "image/png", form_factor: "wide", label: "Plan by category and check your monthly totals" },
          { src: "/app/screenshots/plan-narrow.png", sizes: "375x820", type: "image/png", form_factor: "narrow", label: "Check available money on your phone" },
        ],
      },
      workbox: {
        navigateFallback: "/app/index.html",
        navigateFallbackDenylist: [/^\/api\//, /^\/docs(?:\/|$)/],
        globPatterns: ["**/*.{js,css,html,svg,woff2}"],
        // A look's fonts are kept from the first time it is used, not fetched for people who never choose it.
        globIgnores: ["looks/fonts/**", "push.js"],
        importScripts: ["/app/push.js"],
        runtimeCaching: [{ urlPattern: /\/app\/looks\/fonts\//, handler: "CacheFirst", options: { cacheName: "look-fonts" } }],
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
        changeOrigin: false,
      },
    },
  },
});
