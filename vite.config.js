
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { VitePWA } from "vite-plugin-pwa";

export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),

    VitePWA({
      strategies: "generateSW",

      // Keep Vite's generated worker separate from public/sw.js.
      filename: "pwa-generated-sw.js",

      // Do not automatically register the generated worker.
      // Smart Biz registers its own public/sw.js.
      injectRegister: null,

      registerType: "autoUpdate",

      includeAssets: [
        "favicon.ico",
        "apple-touch-icon.png",
        "masked-icon.svg",
      ],

      manifest: {
        name: "SmartBiz",
        short_name: "SmartBiz",
        description: "SmartBiz Business Management & Sales Tracker",
        theme_color: "#2563eb",
        background_color: "#ffffff",
        display: "standalone",
      },

      workbox: {
        globPatterns: ["**/*.{js,css,html,ico,png,svg}"],
      },
    }),
  ],
});
