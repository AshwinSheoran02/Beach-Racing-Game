import { defineConfig } from "vite";
export default defineConfig({
  base: "./", // works at a domain root and in a subfolder such as ashwin.top/Beach-Racing-Game
  build: { rollupOptions: { output: { manualChunks: { three: ["three"] } } } },
});
