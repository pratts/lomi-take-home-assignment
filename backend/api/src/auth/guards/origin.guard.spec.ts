import { ForbiddenException, type ExecutionContext } from "@nestjs/common";
import { describe, expect, it } from "vitest";
import { AppConfig } from "../../config/app-config";
import { OriginGuard } from "./origin.guard";

const config = new AppConfig({ JWT_SECRET: "x".repeat(32), ALLOWED_ORIGINS: "http://localhost:8080, https://app.example.com" } as NodeJS.ProcessEnv);
const guard = new OriginGuard(config);

const ctx = (method: string, origin?: string) =>
  ({ switchToHttp: () => ({ getRequest: () => ({ method, headers: origin ? { origin } : {} }) }) }) as unknown as ExecutionContext;

describe("OriginGuard", () => {
  it("allows GET from any origin", () => expect(guard.canActivate(ctx("GET", "https://evil.com"))).toBe(true));
  it("allows POST from an allowed origin", () => expect(guard.canActivate(ctx("POST", "https://app.example.com"))).toBe(true));
  it("rejects POST from a foreign origin", () => expect(() => guard.canActivate(ctx("POST", "https://evil.com"))).toThrow(ForbiddenException));
  it("rejects DELETE from a foreign origin", () => expect(() => guard.canActivate(ctx("DELETE", "https://evil.com"))).toThrow(ForbiddenException));
  it("allows POST with no Origin header (non-browser client)", () => expect(guard.canActivate(ctx("POST"))).toBe(true));
});
