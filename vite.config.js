import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// Smart Biz uses its own service worker (public/sw.js) and its own manifest
// (public/manifest.webmanifest), so no extra PWA plugin is needed here.
export default defineConfig({
  plugins: [react(), tailwindcss()],
});
