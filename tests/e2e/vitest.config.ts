import { resolve } from "node:path";
import { loadEnv } from "vite";
import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    include: ["test/**/*.spec.ts"],
    env: loadEnv("test", resolve(__dirname, "../.."), ""),
    fileParallelism: false,
    testTimeout: 90_000,
    hookTimeout: 60_000,
  },
});
