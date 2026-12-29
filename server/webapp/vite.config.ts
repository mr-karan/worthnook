import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath, URL } from "node:url";

import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  base: "/app/",
  plugins: [
    // Says in the page what React Plumber finds in it, when you start the dev server with PLUMBER_OVERLAY=1.
    // Loaded only here, so a normal build never runs its code.
    ...(process.env.PLUMBER_OVERLAY ? [(await import("@unlocalhosted/react-plumber/vite")).plumb()] : []),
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
      strategies: "injectManifest",
      srcDir: "src",
      filename: "sw.ts",
      injectManifest: {
        globPatterns: ["**/*.{js,css,html,svg,woff2}"],
        // A look's fonts are kept from the first time it is used, not fetched for people who never choose it.
        globIgnores: ["looks/fonts/**", "push.js"],
        // The browser refuses a file that differs from the one built here. src/sw.ts checks index.html, which a proxy may add to.
        manifestTransforms: [(files) => ({
          manifest: files.map((file) => file.url.endsWith(".html") ? file : {
            ...file, integrity: `sha256-${createHash("sha256").update(readFileSync(new URL(`./dist/${file.url}`, import.meta.url))).digest("base64")}`,
          }),
        })],
      },
      devOptions: { enabled: false },
    }),
  ],
  build: {
    rolldownOptions: {
      output: {
        // Few files, so that an update arrives quickly. Sign-in loads only the first two groups, and
        // libraries stay apart because most updates leave them as they are.
        codeSplitting: {
          groups: [
            { name: "start-libs", tags: ["$initial"], test: /node_modules/, priority: 4 },
            { name: "start", tags: ["$initial"], priority: 3 },
            { name: "shared-libs", minShareCount: 2, test: /node_modules/, priority: 2 },
            { name: "shared", minShareCount: 2, priority: 1 },
          ],
        },
      },
    },
  },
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
