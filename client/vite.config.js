import { defineConfig } from "vite";

// Der Browser spricht nur mit Vite; WebSocket und generierte Dateien werden an den Python-Server weitergereicht.
export default defineConfig({
  server: {
    port: 5181,
    strictPort: true,
    proxy: {
      "/ws": { target: "ws://localhost:8000", ws: true },
      "/cache": "http://localhost:8000",
    },
  },
});
