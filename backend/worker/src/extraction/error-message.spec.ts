import { describe, expect, it } from "vitest";
import { toSafeMessage } from "./error-message";

describe("toSafeMessage", () => {
  it("redacts API keys and bearer tokens", () => {
    const m = toSafeMessage(new Error("401 Incorrect API key provided: sk-proj-abcdefgh1234 and Bearer abc.def.ghi"));
    expect(m).not.toMatch(/sk-proj|abcdefgh|abc\.def/);
    expect(m).toContain("[redacted]");
  });
  it("bounds the length and handles non-errors", () => {
    expect(toSafeMessage(new Error("x".repeat(5000))).length).toBeLessThanOrEqual(500);
    expect(toSafeMessage("plain")).toBe("plain");
  });
});
