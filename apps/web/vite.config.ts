import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";
import { defineConfig, lazyPlugins } from "vite-plus";

const API_URL = process.env.API_URL ?? "http://127.0.0.1:3000";
const COLLAB_URL = process.env.COLLAB_URL ?? "ws://127.0.0.1:1234";
const LOCAL_ORIGIN = /^https?:\/\/(?:(?:[^:]+\.)?localhost|127\.0\.0\.1|\[::1\])(?::\d+)?$/;
const cors = { origin: [LOCAL_ORIGIN, "null"] };

export default defineConfig({
  plugins: lazyPlugins(() => [react(), tailwindcss()]),
  resolve: {
    alias: { "@": fileURLToPath(new URL("./src", import.meta.url)) },
  },
  build: {
    rolldownOptions: {
      input: {
        main: fileURLToPath(new URL("./index.html", import.meta.url)),
        "reader-frame": fileURLToPath(new URL("./reader-frame.html", import.meta.url)),
      },
    },
  },
  preview: { cors },
  server: {
    host: true,
    cors,
    proxy: {
      "/api": { target: API_URL },
      "/collab": {
        target: COLLAB_URL,
        ws: true,
        rewrite: (path) => path.replace(/^\/collab/, ""),
      },
    },
  },
});
