import { defineConfig } from "vite";

export default defineConfig({
  server: {
    port: 5173,
    strictPort: false
  },
  preview: {
    port: 4173,
    strictPort: false
  },
  build: {
    // WebGPURenderer (three/webgpu) + top-level module features used here
    // need a modern target; matches the sibling monorepo's apps/viewer
    // vite.config.ts build.target choice.
    target: "es2022"
  }
});
