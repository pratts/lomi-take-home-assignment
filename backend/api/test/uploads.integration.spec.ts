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
import { PrismaClient, Role, hashPassword } from "@app/db";
import { EXTRACTION_QUEUE, extractionJobId } from "@app/contracts";
import { AppModule } from "../src/app.module";
import { configureApp } from "../src/configure-app";
import { FixtureSeeder } from "../src/documents/fixture-seeder";
import { UploadExpirySweeper } from "../src/documents/upload-expiry.sweeper";
import { ensureDatabase, testDatabaseUrl, testRedisUrl } from "./helpers/env";
import { resetDb } from "./helpers/db";

const url = testDatabaseUrl;
const redisUrl = testRedisUrl;
const PASSWORD = "correct-horse-battery";
const FIXTURES = resolve(__dirname, "../../../fixtures");
const invoiceV1 = readFileSync(join(FIXTURES, "documents/invoice-001.pdf"));
const invoiceV2 = readFileSync(join(FIXTURES, "documents/invoice-001.v2.pdf"));

const asPath = (u: string) => { const x = new URL(u); return x.pathname + x.search; };

async function buildApp(env: Record<string, string> = {}): Promise<INestApplication> {
  Object.assign(process.env, { UPLOAD_SWEEP_INTERVAL_MS: "0", REDIS_URL: redisUrl, ...env });
  const ref = await Test.createTestingModule({ imports: [AppModule] }).compile();
  const app = ref.createNestApplication();
  configureApp(app);
  await app.init();
  return app;
}

describe.skipIf(!url)("uploads & ingestion (integration: Postgres + Redis + local storage)", () => {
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
    process.env.STORAGE_LOCAL_DIR = mkdtempSync(join(tmpdir(), "uploads-"));
    app = await buildApp();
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

  const as = async (role: string, server = app) => {
    const a = request.agent(server.getHttpServer());
    await a.post("/auth/login").send({ email: `${role}@test.com`, password: PASSWORD }).expect(200);
    return a;
  };

  describe("signed-URL flow", () => {
    const requestTarget = (a: request.Agent, size = invoiceV1.length) =>
      a.post("/uploads").send({ type: "invoice", title: "Test invoice", filename: "inv.pdf", sizeBytes: size });

    it("create target -> PUT file -> complete -> version verified, job row + queue entry", async () => {
      const a = await as("creator");
      const t = await requestTarget(a).expect(201);
      expect(t.body.upload).toMatchObject({ method: "PUT" });
      expect(t.body.versionNo).toBe(1);

      const before = await prisma.documentVersion.findUniqueOrThrow({ where: { id: t.body.versionId } });
      expect(before.uploadStatus).toBe("awaiting_upload");
      expect(await prisma.extractionJob.count()).toBe(0); // nothing queued until verified

      await request(app.getHttpServer()).put(asPath(t.body.upload.url)).set("Content-Type", "application/pdf").send(invoiceV1).expect(204);
      const done = await a.post(`/versions/${t.body.versionId}/complete`).expect(200);
      expect(done.body).toMatchObject({ versionNo: 1, status: "queued", alreadyCompleted: false });

      const v = await prisma.documentVersion.findUniqueOrThrow({ where: { id: t.body.versionId } });
      expect(v).toMatchObject({ uploadStatus: "verified", filename: "inv.pdf", uploadExpiresAt: null });
      expect(Number(v.sizeBytes)).toBe(invoiceV1.length);
      expect(v.sha256).toMatch(/^[0-9a-f]{64}$/);
      const job = await prisma.extractionJob.findFirstOrThrow({ where: { versionId: v.id } });
      expect(job.status).toBe("queued");
      expect((await prisma.document.findUniqueOrThrow({ where: { id: t.body.documentId } })).latestVersionId).toBe(v.id);
      expect(await queue.getJob(extractionJobId(v.id))).toBeTruthy();
    });

    it("complete is idempotent: a second call creates no second job", async () => {
      const a = await as("creator");
      const t = await requestTarget(a).expect(201);
      await request(app.getHttpServer()).put(asPath(t.body.upload.url)).send(invoiceV1).expect(204);
      await a.post(`/versions/${t.body.versionId}/complete`).expect(200);
      const again = await a.post(`/versions/${t.body.versionId}/complete`).expect(200);
      expect(again.body.alreadyCompleted).toBe(true);
      expect(await prisma.extractionJob.count()).toBe(1);
    });

    it("concurrent completes still create exactly one job", async () => {
      const a = await as("creator");
      const t = await requestTarget(a).expect(201);
      await request(app.getHttpServer()).put(asPath(t.body.upload.url)).send(invoiceV1).expect(204);
      await Promise.all([1, 2, 3].map(() => a.post(`/versions/${t.body.versionId}/complete`)));
      expect(await prisma.extractionJob.count()).toBe(1);
    });

    it("complete before the file arrives -> 409 and the version stays retryable", async () => {
      const a = await as("creator");
      const t = await requestTarget(a).expect(201);
      await a.post(`/versions/${t.body.versionId}/complete`).expect(409);
      expect((await prisma.documentVersion.findUniqueOrThrow({ where: { id: t.body.versionId } })).uploadStatus).toBe("awaiting_upload");
    });

    it("rejects a non-PDF that fits the declared size, and marks the version rejected", async () => {
      const a = await as("creator");
      const junk = Buffer.from("this is definitely not a pdf %%EOF");
      const t = await requestTarget(a, junk.length).expect(201);
      await request(app.getHttpServer()).put(asPath(t.body.upload.url)).send(junk).expect(204);
      await a.post(`/versions/${t.body.versionId}/complete`).expect(422);
      const v = await prisma.documentVersion.findUniqueOrThrow({ where: { id: t.body.versionId } });
      expect(v).toMatchObject({ uploadStatus: "rejected" });
      expect(v.error).toMatch(/not a PDF/);
      expect(await prisma.extractionJob.count()).toBe(0);
      await a.post(`/versions/${t.body.versionId}/complete`).expect(409); // stays rejected
    });

    it("the upload URL refuses a body whose size differs from the declared size", async () => {
      const a = await as("creator");
      const t = await requestTarget(a).expect(201);
      await request(app.getHttpServer()).put(asPath(t.body.upload.url)).send(Buffer.concat([invoiceV1, Buffer.from("extra")])).expect(400);
    });

    it("the upload URL rejects a tampered signature, a tampered key and a missing signature", async () => {
      const a = await as("creator");
      const t = await requestTarget(a).expect(201);
      const p = asPath(t.body.upload.url);
      await request(app.getHttpServer()).put(p.replace(/sig=[0-9a-f]{4}/, "sig=0000")).send(invoiceV1).expect(403);
      await request(app.getHttpServer()).put(p.replace("/documents/", "/documents/x")).send(invoiceV1).expect(403);
      await request(app.getHttpServer()).put(p.split("&sig=")[0]).send(invoiceV1).expect(403);
    });

    it("declared size above the limit -> 422, and no rows are created", async () => {
      const a = await as("creator");
      await requestTarget(a, 10 * 1024 * 1024 + 1).expect(422);
      expect(await prisma.document.count()).toBe(0);
    });

    it("validates the request body", async () => {
      const a = await as("creator");
      await a.post("/uploads").send({ type: "poem", title: "x", filename: "x.pdf", sizeBytes: 5 }).expect(400);
      await a.post("/uploads").send({ type: "invoice", title: "x", filename: "x.pdf", sizeBytes: -1 }).expect(400);
    });

    it("new version target gets the next version number; unknown document -> 404", async () => {
      const a = await as("creator");
      const first = await requestTarget(a).expect(201);
      const second = await a.post(`/documents/${first.body.documentId}/uploads`).send({ filename: "v2.pdf", sizeBytes: invoiceV2.length }).expect(201);
      expect(second.body.versionNo).toBe(2);
      await a.post("/documents/doc-missing/uploads").send({ filename: "v.pdf", sizeBytes: 10 }).expect(404);
    });

    it("complete on an unknown version -> 404", async () => {
      const a = await as("creator");
      await a.post("/versions/00000000-0000-0000-0000-000000000000/complete").expect(404);
    });
  });

  describe("multipart upload (brief-compatible)", () => {
    it("POST /documents stores the file, verifies it and queues extraction", async () => {
      const a = await as("creator");
      const res = await a.post("/documents").field("type", "invoice").field("title", "Meridian").attach("file", invoiceV1, "invoice-001.pdf").expect(201);
      expect(res.body).toMatchObject({ versionNo: 1, status: "queued" });
      const doc = await prisma.document.findUniqueOrThrow({ where: { id: res.body.documentId } });
      expect(doc).toMatchObject({ type: "invoice", title: "Meridian", latestVersionId: res.body.versionId, liveVersionId: null });
      expect(await prisma.extractionJob.count({ where: { versionId: res.body.versionId, status: "queued" } })).toBe(1);
      expect(await queue.getJob(extractionJobId(res.body.versionId))).toBeTruthy();
      const v = await prisma.documentVersion.findUniqueOrThrow({ where: { id: res.body.versionId } });
      expect(v.uploadStatus).toBe("verified");
    });

    it("POST /documents/:id/versions adds version 2 and keeps version 1", async () => {
      const a = await as("creator");
      const first = await a.post("/documents").field("type", "invoice").attach("file", invoiceV1, "invoice-001.pdf").expect(201);
      const second = await a.post(`/documents/${first.body.documentId}/versions`).attach("file", invoiceV2, "invoice-001.v2.pdf").expect(201);
      expect(second.body.versionNo).toBe(2);
      const doc = await prisma.document.findUniqueOrThrow({ where: { id: first.body.documentId }, include: { versions: true } });
      expect(doc.versions.map((v) => v.versionNo).sort()).toEqual([1, 2]);
      expect(doc.latestVersionId).toBe(second.body.versionId);
      expect(doc.liveVersionId).toBeNull(); // not live until reviewed
      expect(doc.versions[0].fileKey).not.toBe(doc.versions[1].fileKey);
    });

    it("concurrent version uploads get distinct version numbers", async () => {
      const a = await as("creator");
      const first = await a.post("/documents").field("type", "invoice").attach("file", invoiceV1, "a.pdf").expect(201);
      const results = await Promise.all([1, 2, 3, 4].map(() => a.post(`/documents/${first.body.documentId}/versions`).attach("file", invoiceV2, "b.pdf")));
      expect(results.every((r) => r.status === 201)).toBe(true);
      expect(results.map((r) => r.body.versionNo).sort()).toEqual([2, 3, 4, 5]);
    });

    it("rejects a non-PDF without creating any rows", async () => {
      const a = await as("creator");
      await a.post("/documents").field("type", "invoice").attach("file", Buffer.from("hello world"), "x.pdf").expect(422);
      expect(await prisma.document.count()).toBe(0);
    });

    it("rejects a file over the size limit with 413", async () => {
      const a = await as("creator");
      await a.post("/documents").field("type", "invoice").attach("file", Buffer.alloc(10 * 1024 * 1024 + 10, 1), "big.pdf").expect(413);
      expect(await prisma.document.count()).toBe(0);
    });

    it("400s on a missing file or an invalid type; 404s for an unknown document", async () => {
      const a = await as("creator");
      await a.post("/documents").field("type", "invoice").expect(400);
      await a.post("/documents").field("type", "poem").attach("file", invoiceV1, "x.pdf").expect(400);
      await a.post("/documents/doc-missing/versions").attach("file", invoiceV1, "x.pdf").expect(404);
    });
  });

  describe("authorization", () => {
    it.each(["reviewer", "read_only"])("%s cannot upload by any path", async (role) => {
      const a = await as(role);
      await a.post("/documents").field("type", "invoice").attach("file", invoiceV1, "x.pdf").expect(403);
      await a.post("/uploads").send({ type: "invoice", title: "t", filename: "f.pdf", sizeBytes: 10 }).expect(403);
      await a.post("/versions/00000000-0000-0000-0000-000000000000/complete").expect(403);
      expect(await prisma.document.count()).toBe(0);
    });

    it("anonymous callers get 401 on every upload route", async () => {
      const s = request(app.getHttpServer());
      await s.post("/documents").field("type", "invoice").attach("file", invoiceV1, "x.pdf").expect(401);
      await s.post("/uploads").send({}).expect(401);
      await s.post("/versions/x/complete").expect(401);
    });
  });

  describe("resilience", () => {
    it("still accepts an upload when Redis is down; the job row is queued for recovery", async () => {
      const down = await buildApp({ REDIS_URL: "redis://127.0.0.1:6399" });
      try {
        const a = await as("creator", down);
        const res = await a.post("/documents").field("type", "invoice").attach("file", invoiceV1, "x.pdf").expect(201);
        expect(await prisma.extractionJob.count({ where: { versionId: res.body.versionId, status: "queued" } })).toBe(1);
        expect(await queue.getJob(extractionJobId(res.body.versionId))).toBeFalsy(); // not published
      } finally {
        await down.close();
        process.env.REDIS_URL = redisUrl;
      }
    });

    it("the sweeper rejects abandoned uploads past expiry and leaves fresh ones alone", async () => {
      const a = await as("creator");
      const stale = await a.post("/uploads").send({ type: "invoice", title: "t", filename: "f.pdf", sizeBytes: 100 }).expect(201);
      const fresh = await a.post("/uploads").send({ type: "lease", title: "t", filename: "f.pdf", sizeBytes: 100 }).expect(201);
      await prisma.documentVersion.update({ where: { id: stale.body.versionId }, data: { uploadExpiresAt: new Date(Date.now() - 1000) } });
      const count = await app.get(UploadExpirySweeper).sweep();
      expect(count).toBe(1);
      expect(await prisma.documentVersion.findUniqueOrThrow({ where: { id: stale.body.versionId } })).toMatchObject({ uploadStatus: "rejected", error: expect.stringMatching(/expired/) });
      expect((await prisma.documentVersion.findUniqueOrThrow({ where: { id: fresh.body.versionId } })).uploadStatus).toBe("awaiting_upload");
      await a.post(`/versions/${stale.body.versionId}/complete`).expect(409);
    });
  });

  describe("fixture seeding", () => {
    it("seeds version 1 of each fixture document and is idempotent", async () => {
      process.env.FIXTURES_DIR = FIXTURES;
      const seeder = await buildApp({ FIXTURES_DIR: FIXTURES });
      try {
        const first = await seeder.get(FixtureSeeder).run();
        expect(first.seeded.sort()).toEqual(["doc-invoice-001", "doc-lease-001", "doc-report-001"]);
        const second = await seeder.get(FixtureSeeder).run();
        expect(second.seeded).toEqual([]);
        expect(second.skipped).toHaveLength(3);
        expect(await prisma.documentVersion.count()).toBe(3);
        expect(await prisma.extractionJob.count({ where: { status: "queued" } })).toBe(3);
        const invoice = await prisma.document.findUniqueOrThrow({ where: { id: "doc-invoice-001" }, include: { versions: true } });
        expect(invoice.versions).toHaveLength(1); // v2 is deliberately not seeded
        expect(invoice.type).toBe("invoice");
      } finally {
        await seeder.close();
      }
    });
  });

  it("writes audit entries for upload events", async () => {
    const a = await as("creator");
    await a.post("/documents").field("type", "invoice").attach("file", invoiceV1, "x.pdf").expect(201);
    await new Promise((r) => setTimeout(r, 100));
    expect(await prisma.auditLog.count({ where: { action: "version.ingested" } })).toBe(1);
    expect(await prisma.auditLog.count({ where: { action: "http.POST", entityId: "/documents" } })).toBe(1);
  });
});
