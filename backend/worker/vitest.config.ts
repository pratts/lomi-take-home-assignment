import { resolve } from "node:path";
import swc from "unplugin-swc";
import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";

export default defineConfig({
  plugins: [swc.vite({ module: { type: "es6" } })],
  test: {
    globals: false,
    include: ["src/**/*.spec.ts", "test/**/*.spec.ts"],
    env: loadEnv("test", resolve(__dirname, "../.."), ""),
    fileParallelism: false,
  },
});
