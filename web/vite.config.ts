import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";

// "recorded" mode builds the hosted demo: the same app, answering from files
// in recorded/ and not from the API.
export default defineConfig(({ mode }) => ({
  plugins: [react(), tailwindcss()],
  publicDir: mode === "recorded" ? "recorded" : false,
  resolve: { alias: { "@": "/src" } },
  build: { outDir: mode === "recorded" ? "dist-recorded" : "dist" },
  server: { port: 5173, strictPort: true, proxy: { "/api": "http://127.0.0.1:8080" } },
}));
