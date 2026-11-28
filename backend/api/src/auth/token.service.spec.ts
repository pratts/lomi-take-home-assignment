import { JwtService } from "@nestjs/jwt";
import { describe, expect, it } from "vitest";
import { AppConfig } from "../config/app-config";
import { TokenService } from "./token.service";

const env = (extra: Record<string, string> = {}) => ({ JWT_SECRET: "s".repeat(40), ...extra }) as NodeJS.ProcessEnv;
const make = (e = env()) => {
  const config = new AppConfig(e);
  return { config, svc: new TokenService(new JwtService({ secret: config.jwtSecret }), config) };
};
const payload = { sub: "u1", email: "a@b.com", role: "reviewer" as const };

describe("TokenService", () => {
  it("round-trips a valid token", async () => {
    const { svc } = make();
    expect(await svc.verifyAccess(await svc.signAccess(payload))).toEqual(payload);
  });

  it("rejects an expired token", async () => {
    const { svc } = make(env({ JWT_ACCESS_TTL: "1" }));
    const token = await svc.signAccess(payload);
    await new Promise((r) => setTimeout(r, 2100));
    expect(await svc.verifyAccess(token)).toBeNull();
  });

  it("rejects a tampered payload (role escalation)", async () => {
    const { svc } = make();
    const [h, , s] = (await svc.signAccess(payload)).split(".");
    const forged = Buffer.from(JSON.stringify({ ...payload, role: "creator", exp: 9999999999 })).toString("base64url");
    expect(await svc.verifyAccess(`${h}.${forged}.${s}`)).toBeNull();
  });

  it("rejects a token signed with another secret", async () => {
    const a = make(env({ JWT_SECRET: "a".repeat(40) }));
    const b = make(env({ JWT_SECRET: "b".repeat(40) }));
    expect(await b.svc.verifyAccess(await a.svc.signAccess(payload))).toBeNull();
  });

  it("rejects alg=none tokens", async () => {
    const { svc } = make();
    const enc = (o: object) => Buffer.from(JSON.stringify(o)).toString("base64url");
    expect(await svc.verifyAccess(`${enc({ alg: "none", typ: "JWT" })}.${enc({ ...payload, exp: 9999999999 })}.`)).toBeNull();
  });

  it("rejects a token with an unknown role", async () => {
    const { svc } = make();
    expect(await svc.verifyAccess(await svc.signAccess({ ...payload, role: "admin" as never }))).toBeNull();
  });

  it("hashes refresh tokens deterministically and never stores them raw", () => {
    const { svc } = make();
    const t = svc.newRefreshToken();
    expect(svc.hashRefreshToken(t)).toBe(svc.hashRefreshToken(t));
    expect(svc.hashRefreshToken(t)).not.toContain(t);
    expect(svc.newRefreshToken()).not.toBe(t);
  });
});
