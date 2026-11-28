import { execSync } from "node:child_process";
import { resolve } from "node:path";
import { Controller, Get, Post, type INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { configureApp } from "../src/configure-app";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient, Role, hashPassword } from "@app/db";
import { ensureDatabase, testDatabaseUrl } from "./helpers/env";
import { AppModule } from "../src/app.module";
import { MinRole } from "../src/auth/decorators/min-role";

// Routes used only to verify the role matrix end to end.
@Controller("probe")
class ProbeController {
  @Get("read") @MinRole("read_only") read() { return { ok: true }; }
  @Post("review") @MinRole("reviewer") review() { return { ok: true }; }
  @Post("create") @MinRole("creator") create() { return { ok: true }; }
  @Get("undeclared") undeclared() { return { ok: true }; }
}

const url = testDatabaseUrl;
const PASSWORD = "correct-horse-battery";

describe.skipIf(!url)("auth (integration, real Postgres)", () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  const agent = () => request.agent(app.getHttpServer());

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    await ensureDatabase(url!);
    execSync("pnpm exec prisma migrate deploy", { cwd: resolve(__dirname, "../../packages/db"), env: { ...process.env, DATABASE_URL: url }, stdio: "pipe" });
    prisma = new PrismaClient({ datasources: { db: { url } } });
    const ref = await Test.createTestingModule({ imports: [AppModule], controllers: [ProbeController] }).compile();
    app = ref.createNestApplication();
    configureApp(app);
    await app.init();
  });

  beforeEach(async () => {
    await prisma.auditLog.deleteMany();
    await prisma.refreshToken.deleteMany();
    await prisma.user.deleteMany();
    const passwordHash = await hashPassword(PASSWORD);
    for (const role of [Role.creator, Role.reviewer, Role.read_only]) {
      await prisma.user.create({ data: { email: `${role}@test.com`, role, passwordHash } });
    }
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
  });

  const login = (a: ReturnType<typeof agent>, role = "creator", password = PASSWORD) =>
    a.post("/auth/login").send({ email: `${role}@test.com`, password });

  it("logs in, sets httpOnly cookies, and never returns tokens in the body", async () => {
    const res = await login(agent());
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ user: expect.objectContaining({ email: "creator@test.com", role: "creator" }) });
    const cookies = res.headers["set-cookie"] as unknown as string[];
    expect(cookies).toHaveLength(2);
    for (const c of cookies) {
      expect(c).toMatch(/HttpOnly/i);
      expect(c).toMatch(/SameSite=Strict/i);
    }
    expect(cookies.find((c) => c.startsWith("refresh_token"))).toMatch(/Path=\/auth/);
  });

  it("rejects a wrong password and an unknown user with the same 401", async () => {
    const bad = await login(agent(), "creator", "nope");
    const unknown = await agent().post("/auth/login").send({ email: "ghost@test.com", password: "x" });
    expect(bad.status).toBe(401);
    expect(unknown.status).toBe(401);
    expect(unknown.body.message).toBe(bad.body.message);
    expect(await prisma.auditLog.count({ where: { action: "auth.login_failed" } })).toBe(2);
  });

  it("returns 400 for a malformed login body", async () => {
    expect((await agent().post("/auth/login").send({ email: "not-an-email" })).status).toBe(400);
  });

  it("serves /auth/me from the cookie and 401s without it", async () => {
    const a = agent();
    await login(a, "reviewer");
    const me = await a.get("/auth/me");
    expect(me.status).toBe(200);
    expect(me.body.user).toMatchObject({ email: "reviewer@test.com", role: "reviewer" });
    expect((await request(app.getHttpServer()).get("/auth/me")).status).toBe(401);
  });

  it("rejects a garbage access cookie", async () => {
    expect((await request(app.getHttpServer()).get("/auth/me").set("Cookie", "access_token=junk")).status).toBe(401);
  });

  describe("role matrix", () => {
    const matrix: Array<[string, string, string, number]> = [
      // role, method, path, expected status
      ["creator", "get", "/probe/read", 200], ["reviewer", "get", "/probe/read", 200], ["read_only", "get", "/probe/read", 200],
      ["creator", "post", "/probe/review", 201], ["reviewer", "post", "/probe/review", 201], ["read_only", "post", "/probe/review", 403],
      ["creator", "post", "/probe/create", 201], ["reviewer", "post", "/probe/create", 403], ["read_only", "post", "/probe/create", 403],
      ["creator", "get", "/probe/undeclared", 403],
    ];
    for (const [role, method, path, status] of matrix) {
      it(`${role} ${method.toUpperCase()} ${path} -> ${status}`, async () => {
        const a = agent();
        await login(a, role);
        expect((await (a as never as Record<string, (p: string) => request.Test>)[method](path)).status).toBe(status);
      });
    }
    it("unauthenticated request to a protected route -> 401", async () => {
      expect((await request(app.getHttpServer()).get("/probe/read")).status).toBe(401);
    });
  });

  describe("refresh tokens", () => {
    it("rotates on refresh and keeps the session working", async () => {
      const a = agent();
      const first = await login(a);
      const refreshed = await a.post("/auth/refresh");
      expect(refreshed.status).toBe(200);
      const newRefresh = (refreshed.headers["set-cookie"] as unknown as string[]).find((c) => c.startsWith("refresh_token"))!;
      expect(newRefresh.split(";")[0]).not.toBe((first.headers["set-cookie"] as unknown as string[]).find((c) => c.startsWith("refresh_token"))!.split(";")[0]);
      expect((await a.get("/auth/me")).status).toBe(200);
      expect(await prisma.refreshToken.count()).toBe(2);
    });

    it("detects reuse of a rotated token and revokes the whole family", async () => {
      const a = agent();
      const first = await login(a);
      const stolen = (first.headers["set-cookie"] as unknown as string[]).find((c) => c.startsWith("refresh_token"))!.split(";")[0];
      expect((await a.post("/auth/refresh")).status).toBe(200); // legit rotation
      const replay = await request(app.getHttpServer()).post("/auth/refresh").set("Cookie", stolen);
      expect(replay.status).toBe(401);
      // the legitimate, newest token is now dead too
      expect((await a.post("/auth/refresh")).status).toBe(401);
      expect(await prisma.refreshToken.count({ where: { revokedAt: null } })).toBe(0);
      expect(await prisma.auditLog.count({ where: { action: "auth.refresh_reuse_detected" } })).toBeGreaterThanOrEqual(1);
    });

    it("401s refresh without a cookie", async () => {
      expect((await request(app.getHttpServer()).post("/auth/refresh")).status).toBe(401);
    });

    it("stores only a hash of the refresh token", async () => {
      const res = await login(agent());
      const raw = (res.headers["set-cookie"] as unknown as string[]).find((c) => c.startsWith("refresh_token"))!.split(";")[0].split("=")[1];
      const rows = await prisma.refreshToken.findMany();
      expect(rows.every((r) => !r.tokenHash.includes(raw))).toBe(true);
    });

    it("logout revokes the refresh token and clears cookies", async () => {
      const a = agent();
      const first = await login(a);
      const token = (first.headers["set-cookie"] as unknown as string[]).find((c) => c.startsWith("refresh_token"))!.split(";")[0];
      const out = await a.post("/auth/logout");
      expect(out.status).toBe(204);
      expect(await prisma.refreshToken.count({ where: { revokedAt: null } })).toBe(0);
      expect((await request(app.getHttpServer()).post("/auth/refresh").set("Cookie", token)).status).toBe(401);
    });
  });

  it("rejects state-changing requests from a foreign Origin (CSRF)", async () => {
    const a = agent();
    await login(a);
    expect((await a.post("/probe/create").set("Origin", "https://evil.example")).status).toBe(403);
  });

  it("audits state-changing requests with the actor from the token", async () => {
    const a = agent();
    await login(a);
    await a.post("/probe/create");
    await new Promise((r) => setTimeout(r, 100));
    const row = await prisma.auditLog.findFirst({ where: { action: "http.POST" } });
    expect(row?.actorId).toBeTruthy();
    expect(row?.payload).toMatchObject({ path: "/probe/create", status: 201 });
  });
});
