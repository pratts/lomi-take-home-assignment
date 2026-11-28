import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { createLogger } from "./index";

describe("createLogger", () => {
  it("writes JSON lines tagged with the service to <logDir>/<service>.log", async () => {
    const dir = mkdtempSync(join(tmpdir(), "logger-"));
    const log = createLogger({ service: "test-svc", logDir: dir, level: "info" });
    log.info({ a: 1 }, "hello");
    await new Promise((r) => setTimeout(r, 200));
    const line = JSON.parse(readFileSync(join(dir, "test-svc.log"), "utf8").trim().split("\n")[0]);
    expect(line).toMatchObject({ service: "test-svc", msg: "hello", a: 1 });
  });
});
