import type { Response } from "express";
import { describe, expect, it, vi } from "vitest";
import { AppConfig } from "../config/app-config";
import { AuthCookieService } from "./auth-cookie.service";

const make = (extra: Record<string, string> = {}) =>
  new AuthCookieService(new AppConfig({ JWT_SECRET: "s".repeat(40), ...extra } as NodeJS.ProcessEnv));
const fakeRes = () => ({ cookie: vi.fn(), clearCookie: vi.fn() }) as unknown as Response & { cookie: ReturnType<typeof vi.fn>; clearCookie: ReturnType<typeof vi.fn> };

describe("AuthCookieService", () => {
  it("sets httpOnly cookies; refresh is scoped to the auth path", () => {
    const res = fakeRes();
    make({ COOKIE_PATH_PREFIX: "/api" }).set(res, { access: "a", refresh: "r" });
    const [[, , access], [, , refresh]] = res.cookie.mock.calls;
    expect(access).toMatchObject({ httpOnly: true, sameSite: "strict", path: "/", maxAge: 900_000 });
    expect(refresh).toMatchObject({ httpOnly: true, sameSite: "strict", path: "/api/auth", maxAge: 604_800_000 });
  });

  it("forces Secure when SameSite=None", () => {
    const res = fakeRes();
    make({ COOKIE_SAMESITE: "none", COOKIE_SECURE: "false" }).set(res, { access: "a", refresh: "r" });
    expect(res.cookie.mock.calls[0][2]).toMatchObject({ secure: true, sameSite: "none" });
  });

  it("clears both cookies with matching path", () => {
    const res = fakeRes();
    make().clear(res);
    expect(res.clearCookie.mock.calls.map((c) => [c[0], c[1].path])).toEqual([["access_token", "/"], ["refresh_token", "/auth"]]);
  });
});
