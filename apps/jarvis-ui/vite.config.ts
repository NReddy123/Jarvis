import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

const isTauri = Boolean(process.env.TAURI_ENV_PLATFORM);

export default defineConfig({
  plugins: [react()],
  clearScreen: false,
  server: {
    host: isTauri ? "127.0.0.1" : "0.0.0.0",
    port: isTauri ? 1420 : 3000,
    strictPort: true,
  },
});
