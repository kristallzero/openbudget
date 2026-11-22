import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { buildVersion } from "./buildVersion";
import { version } from "./package.json";

export default defineConfig(({ mode }) => ({
  base: mode === "desktop" ? "./" : "/",
  plugins: [react(), buildVersion(version)],
  build: {
    outDir: mode === "desktop" ? "dist-desktop" : "dist",
    rollupOptions: {
      output: {
        manualChunks: {
          react: ["react", "react-dom", "react-router-dom"],
          data: ["@tanstack/react-query", "openapi-fetch"],
          forms: ["react-hook-form", "@hookform/resolvers", "zod"],
        },
      },
    },
  },
  server: {
    host: "0.0.0.0",
    port: 5173,
    proxy: { "/api": "http://localhost:8080", "/health": "http://localhost:8080" },
  },
}));
