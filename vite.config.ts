import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath, URL } from "node:url";

// Configuración de Vite alineada con Tauri 2:
// - puerto fijo 1420 (devUrl de src-tauri/tauri.conf.json)
// - HMR sobre ese mismo puerto
// - `clearScreen: false` para no perder los logs de Rust
const host = process.env.TAURI_DEV_HOST;

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
    },
  },
  clearScreen: false,
  server: {
    port: 1420,
    strictPort: true,
    host: host || false,
    hmr: host ? { protocol: "ws", host, port: 1421 } : undefined,
    watch: {
      ignored: ["**/src-tauri/**"],
    },
  },
  envPrefix: ["VITE_", "TAURI_ENV_*"],
  build: {
    target: "chrome110",
    minify: process.env.TAURI_ENV_DEBUG ? false : "esbuild",
    sourcemap: Boolean(process.env.TAURI_ENV_DEBUG),
    rollupOptions: {
      // Dos ventanas, dos entradas. `index.html` es la app completa;
      // `island.html` solo carga la isla (sin duplicar la app).
      input: {
        main: fileURLToPath(new URL("./index.html", import.meta.url)),
        island: fileURLToPath(new URL("./island.html", import.meta.url)),
      },
    },
  },
});
