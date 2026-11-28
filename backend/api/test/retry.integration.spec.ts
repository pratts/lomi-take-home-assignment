import { execSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { Queue } from "bullmq";
import IORedis from "ioredis";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { EXTRACTION_QUEUE, extractionJobId } from "@app/contracts";
import { PrismaClient, Role, hashPassword } from "@app/db";
import { AppModule } from "../src/app.module";
import { configureApp } from "../src/configure-app";
import { ensureDatabase, testDatabaseUrl, testRedisUrl } from "./helpers/env";
import { resetDb } from "./helpers/db";

const url = testDatabaseUrl;
const redisUrl = testRedisUrl;
const PASSWORD = "correct-horse-battery";
const invoice = readFileSync(resolve(__dirname, "../../../fixtures/documents/invoice-001.pdf"));

describe.skipIf(!url)("POST /versions/:id/retry (integration)", () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let queue: Queue;
  let redis: IORedis;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    await ensureDatabase(url!);
    execSync("pnpm exec prisma migrate deploy", { cwd: resolve(__dirname, "../../packages/db"), env: { ...process.env, DATABASE_URL: url }, stdio: "pipe" });
    prisma = new PrismaClient({ datasources: { db: { url } } });
    redis = new IORedis(redisUrl, { maxRetriesPerRequest: null });
    queue = new Queue(EXTRACTION_QUEUE, { connection: redis });
    Object.assign(process.env, { UPLOAD_SWEEP_INTERVAL_MS: "0", REDIS_URL: redisUrl, STORAGE_LOCAL_DIR: mkdtempSync(join(tmpdir(), "retry-")) });
    const ref = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = ref.createNestApplication();
    configureApp(app);
    await app.init();
  });

  beforeEach(async () => {
    await resetDb(prisma);
    await queue.obliterate({ force: true });
    const passwordHash = await hashPassword(PASSWORD);
    for (const role of [Role.creator, Role.reviewer, Role.read_only]) await prisma.user.create({ data: { email: `${role}@test.com`, role, passwordHash } });
  });

  afterAll(async () => {
    await app?.close();
    await queue?.close();
    redis?.disconnect();
    await prisma?.$disconnect();
  });

  const as = async (role: string) => {
    const a = request.agent(app.getHttpServer());
    await a.post("/auth/login").send({ email: `${role}@test.com`, password: PASSWORD }).expect(200);
    return a;
  };

  /** Uploads a document through the API, then marks its extraction as the worker would have. */
  async function versionInState(status: "failed" | "extracted" | "extracting" | "queued") {
    const creator = await as("creator");
    const res = await creator.post("/documents").field("type", "invoice").attach("file", invoice, "i.pdf").expect(201);
    await queue.obliterate({ force: true });
    const failed = status === "failed";
    await prisma.documentVersion.update({ where: { id: res.body.versionId }, data: { status, error: failed ? "LLM exploded" : null } });
    await prisma.extractionJob.updateMany({ where: { versionId: res.body.versionId }, data: { status: failed ? "failed" : "running", attempts: 3, error: failed ? "LLM exploded" : null, leaseUntil: failed ? null : new Date() } });
    return res.body.versionId as string;
  }

  it("re-queues a failed version: status, job row and queue entry are reset", async () => {
    const id = await versionInState("failed");
    const res = await (await as("reviewer")).post(`/versions/${id}/retry`).expect(202);
    expect(res.body).toEqual({ versionId: id, status: "queued" });
    expect(await prisma.documentVersion.findUniqueOrThrow({ where: { id } })).toMatchObject({ status: "queued", error: null });
    expect(await prisma.extractionJob.findFirstOrThrow({ where: { versionId: id } })).toMatchObject({ status: "queued", attempts: 0, error: null, leaseUntil: null });
    expect(await queue.getJob(extractionJobId(id))).toBeTruthy();
    expect(await prisma.auditLog.count({ where: { action: "extraction.retry", entityId: id } })).toBe(1);
  });

  it("a creator can retry too (creators can do everything reviewers can)", async () => {
    const id = await versionInState("failed");
    await (await as("creator")).post(`/versions/${id}/retry`).expect(202);
  });

  it("read-only users cannot retry and nothing changes", async () => {
    const id = await versionInState("failed");
    await (await as("read_only")).post(`/versions/${id}/retry`).expect(403);
    expect((await prisma.documentVersion.findUniqueOrThrow({ where: { id } })).status).toBe("failed");
  });

  it("anonymous callers get 401", async () => {
    await request(app.getHttpServer()).post("/versions/x/retry").expect(401);
  });

  it.each(["extracted", "extracting", "queued"] as const)("refuses to retry a version that is %s (409) and leaves it untouched", async (status) => {
    const id = await versionInState(status);
    const res = await (await as("reviewer")).post(`/versions/${id}/retry`).expect(409);
    expect(res.body.message).toMatch(/Only failed versions/);
    expect((await prisma.documentVersion.findUniqueOrThrow({ where: { id } })).status).toBe(status);
    expect(await queue.getJob(extractionJobId(id))).toBeFalsy();
  });

  it("two simultaneous retries queue the version once", async () => {
    const id = await versionInState("failed");
    const a = await as("reviewer");
    const b = await as("creator");
    const results = await Promise.all([a.post(`/versions/${id}/retry`), b.post(`/versions/${id}/retry`)]);
    expect(results.map((r) => r.status).sort()).toEqual([202, 409]);
  });

  it("404s for an unknown version", async () => {
    await (await as("reviewer")).post("/versions/00000000-0000-0000-0000-000000000000/retry").expect(404);
  });

  it("refuses a version that was rejected at upload time", async () => {
    const id = await versionInState("failed");
    await prisma.documentVersion.update({ where: { id }, data: { uploadStatus: "rejected" } });
    await (await as("reviewer")).post(`/versions/${id}/retry`).expect(409);
  });
});
