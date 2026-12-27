import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import path from "node:path";

// renderer 侧构建：不碰 Node 内建模块（node:sqlite 在 main 侧，票 02 Q5）。
export default defineConfig({
  root: path.resolve(__dirname, "src/renderer"),
  base: "./",
  publicDir: path.resolve(__dirname, "src/renderer/public"),
  plugins: [react(), tailwindcss()],
  build: {
    outDir: path.resolve(__dirname, "dist/renderer"),
    emptyOutDir: true,
  },
  server: {
    port: 5183,
    strictPort: true,
  },
});
