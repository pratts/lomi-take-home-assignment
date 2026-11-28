import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "@playwright/test";

/** Reads KEY=value pairs from the repo's .env without overriding anything already set. */
function loadRootEnv(): void {
  try {
    for (const line of readFileSync(resolve(__dirname, "../../.env"), "utf8").split("\n")) {
      const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
      if (m && process.env[m[1]] === undefined) process.env[m[1]] = m[2];
    }
  } catch {
    /* no .env: the variables must be set in the environment */
  }
}
loadRootEnv();

// Runs against a RUNNING stack (scripts/up.sh). Use the mock LLM for deterministic answers (no OPENAI_API_KEY in .env).
export default defineConfig({
  testDir: "./test",
  timeout: 90_000,
  expect: { timeout: 15_000 },
  workers: 1,
  fullyParallel: false,
  reporter: [["list"]],
  use: { baseURL: process.env.UI_BASE_URL ?? `http://localhost:${process.env.WEB_PORT ?? 8080}`, trace: "retain-on-failure", screenshot: "only-on-failure" },
  projects: [{ name: "chromium", use: { browserName: "chromium" } }],
});
