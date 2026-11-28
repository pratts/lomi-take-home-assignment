import { execSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { INestApplicationContext } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { Queue } from "bullmq";
import IORedis from "ioredis";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { EXTRACTION_QUEUE, extractionJobId } from "@app/contracts";
import { PrismaClient } from "@app/db";
import { LocalStorageAdapter } from "@app/storage";
import { WorkerConfig } from "../src/config/worker-config";
import { ExtractionModule } from "../src/extraction/extraction.module";
import { ExtractionOrchestrator } from "../src/extraction/extraction-orchestrator";
import { RecoverySweeper } from "../src/extraction/recovery-sweeper";
import { LLM } from "../src/llm/llm-provider";
import { ExtractionWorkerService } from "../src/queue/extraction-worker.service";
import { STORAGE } from "../src/storage.token";
import { resetDb } from "./helpers/db";
import { ensureDatabase, testDatabaseUrl, testRedisUrl } from "./helpers/env";
import { answer, FakeLlm } from "./helpers/fake-llm";

const url = testDatabaseUrl;
const redisUrl = testRedisUrl;
const invoicePdf = readFileSync(resolve(__dirname, "../../../fixtures/documents/invoice-001.pdf"));
const invoiceV2Pdf = readFileSync(resolve(__dirname, "../../../fixtures/documents/invoice-001.v2.pdf"));

const goodInvoice = () =>
  answer([
    { field: "invoice_number", value: "INV-2025-0847", evidence: "Invoice Number: INV-2025-0847" },
    { field: "issue_date", value: "2025-09-14", evidence: "Issue Date: 2025-09-14" },
    { field: "due_date", value: "2025-10-14", evidence: "Due Date: 2025-10-14" },
    { field: "vendor_name", value: "MERIDIAN OFFICE SUPPLIES LLC", evidence: "MERIDIAN OFFICE SUPPLIES LLC" },
    { field: "total_amount", value: "5230.29", evidence: "Total Due: $5,230.29" },
  ]);

describe.skipIf(!url)("recovery, leases and ordering (integration)", () => {
  let prisma: PrismaClient;
  let storage: LocalStorageAdapter;
  let redis: IORedis;
  let queue: Queue;
  let llm: FakeLlm;
  let app: INestApplicationContext | undefined;
  let n = 0;

  async function boot(env: Record<string, string> = {}, withQueueWorker = false) {
    const cfg = new WorkerConfig({ REDIS_URL: redisUrl, OPENAI_API_KEY: "k", OPENAI_MODEL: "m", SWEEP_INTERVAL_MS: "0", REQUEUE_GRACE_SECONDS: "0", ...env } as NodeJS.ProcessEnv);
    const builder = Test.createTestingModule({ imports: [ExtractionModule] })
      .overrideProvider(WorkerConfig).useValue(cfg)
      .overrideProvider(STORAGE).useValue(storage)
      .overrideProvider(LLM).useValue(llm);
    if (!withQueueWorker) builder.overrideProvider(ExtractionWorkerService).useValue({});
    app = await (await builder.compile()).init();
    return { orchestrator: app.get(ExtractionOrchestrator), sweeper: app.get(RecoverySweeper) };
  }

  async function seedDoc(docId = `doc-r-${++n}`) {
    await prisma.document.create({ data: { id: docId, type: "invoice", title: docId } });
    return docId;
  }

  /** A verified version with its file stored and a queued job, as the API leaves it. */
  async function seedVersion(docId: string, versionNo = 1, opts: { uploadStatus?: "verified" | "awaiting_upload"; pdf?: Buffer } = {}) {
    const fileKey = `documents/${docId}/v${versionNo}-${++n}.pdf`;
    const pdf = opts.pdf ?? invoicePdf;
    await storage.put(fileKey, pdf);
    const version = await prisma.documentVersion.create({
      data: { documentId: docId, versionNo, filename: "f.pdf", fileKey, sizeBytes: pdf.length, uploadStatus: opts.uploadStatus ?? "verified", sha256: "x" },
    });
    const job = await prisma.extractionJob.create({ data: { versionId: version.id } });
    return { versionId: version.id, jobId: job.id };
  }

  const version = (id: string) => prisma.documentVersion.findUniqueOrThrow({ where: { id } });
  const job = (id: string) => prisma.extractionJob.findUniqueOrThrow({ where: { id } });
  const inRedis = async (versionId: string) => Boolean(await queue.getJob(extractionJobId(versionId)));
  const expireLease = (jobId: string, attempts = 1) =>
    prisma.extractionJob.update({ where: { id: jobId }, data: { status: "running", attempts, leaseUntil: new Date(Date.now() - 1000) } });

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    await ensureDatabase(url!);
    execSync("pnpm exec prisma migrate deploy", { cwd: resolve(__dirname, "../../packages/db"), env: { ...process.env, DATABASE_URL: url }, stdio: "pipe" });
    prisma = new PrismaClient({ datasources: { db: { url } } });
    storage = new LocalStorageAdapter({ baseDir: mkdtempSync(join(tmpdir(), "recovery-store-")), signingSecret: "s".repeat(40), publicBaseUrl: "http://x" });
    redis = new IORedis(redisUrl, { maxRetriesPerRequest: null });
    queue = new Queue(EXTRACTION_QUEUE, { connection: redis });
  });

  beforeEach(async () => {
    await resetDb(prisma);
    await queue.obliterate({ force: true });
    llm = new FakeLlm(goodInvoice);
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });

  afterAll(async () => {
    await queue?.close();
    redis?.disconnect();
    await prisma?.$disconnect();
  });

  describe("sweeper: a worker died mid-extraction", () => {
    it("puts a job with an expired lease back in the queue (job + version) and publishes it", async () => {
      const { sweeper } = await boot();
      const { versionId, jobId } = await seedVersion(await seedDoc());
      await expireLease(jobId);
      await prisma.documentVersion.update({ where: { id: versionId }, data: { status: "extracting" } });

      const report = await sweeper.sweep();
      expect(report).toMatchObject({ requeued: 1, failed: 0 });
      expect(await job(jobId)).toMatchObject({ status: "queued", leaseUntil: null });
      expect((await version(versionId)).status).toBe("queued");
      expect(await inRedis(versionId)).toBe(true);
    });

    it("leaves a job alone while its lease is valid", async () => {
      const { sweeper } = await boot();
      const { versionId, jobId } = await seedVersion(await seedDoc());
      await prisma.extractionJob.update({ where: { id: jobId }, data: { status: "running", attempts: 1, leaseUntil: new Date(Date.now() + 60_000) } });
      await prisma.documentVersion.update({ where: { id: versionId }, data: { status: "extracting" } });
      expect(await sweeper.sweep()).toEqual({ requeued: 0, failed: 0, published: 0 });
      expect((await version(versionId)).status).toBe("extracting");
    });

    it("gives up after the maximum number of attempts: the version is visibly failed, not stuck", async () => {
      const { sweeper } = await boot({ MAX_EXTRACTION_ATTEMPTS: "3" });
      const { versionId, jobId } = await seedVersion(await seedDoc());
      await expireLease(jobId, 3);
      await prisma.documentVersion.update({ where: { id: versionId }, data: { status: "extracting" } });

      expect(await sweeper.sweep()).toMatchObject({ requeued: 0, failed: 1 });
      expect(await job(jobId)).toMatchObject({ status: "failed", leaseUntil: null });
      expect(await version(versionId)).toMatchObject({ status: "failed" });
      expect((await version(versionId)).error).toMatch(/worker stopped responding \(3 attempts\)/);
      expect(await inRedis(versionId)).toBe(false); // failed versions wait for a human retry
    });

    it("does not resurrect a version that already finished", async () => {
      const { sweeper } = await boot();
      const { versionId, jobId } = await seedVersion(await seedDoc());
      await expireLease(jobId);
      await prisma.documentVersion.update({ where: { id: versionId }, data: { status: "extracted" } });
      await sweeper.sweep();
      expect((await version(versionId)).status).toBe("extracted");
    });

    it("two sweepers running at once handle the job exactly once", async () => {
      const { sweeper } = await boot();
      const { jobId, versionId } = await seedVersion(await seedDoc());
      await expireLease(jobId);
      await prisma.documentVersion.update({ where: { id: versionId }, data: { status: "extracting" } });
      const reports = await Promise.all([sweeper.sweep(), sweeper.sweep()]);
      expect(reports.reduce((s, r) => s + r.requeued, 0)).toBe(1);
      expect(await job(jobId)).toMatchObject({ status: "queued", attempts: 1 });
    });
  });

  describe("sweeper: Redis lost the message (FLUSHALL, restart, failed publish)", () => {
    it("republishes a queued job that is missing from Redis", async () => {
      const { sweeper } = await boot();
      const { versionId } = await seedVersion(await seedDoc());
      expect(await inRedis(versionId)).toBe(false);
      expect((await sweeper.sweep()).published).toBe(1);
      expect(await inRedis(versionId)).toBe(true);
    });

    it("after a real FLUSHALL, everything queued in Postgres is published again", async () => {
      const { sweeper } = await boot();
      const ids = [(await seedVersion(await seedDoc())).versionId, (await seedVersion(await seedDoc())).versionId];
      await sweeper.sweep();
      await redis.flushall();
      for (const id of ids) expect(await inRedis(id)).toBe(false);
      await sweeper.sweep();
      for (const id of ids) expect(await inRedis(id)).toBe(true);
    });

    it("is idempotent: sweeping repeatedly leaves one queue entry per job", async () => {
      const { sweeper } = await boot();
      const { versionId } = await seedVersion(await seedDoc());
      await sweeper.sweep();
      await sweeper.sweep();
      await sweeper.sweep();
      expect(await queue.getWaitingCount()).toBe(1);
      expect(await inRedis(versionId)).toBe(true);
    });

    it("leaves a brand-new job alone during the grace period (its publisher is probably mid-enqueue)", async () => {
      const { sweeper } = await boot({ REQUEUE_GRACE_SECONDS: "60" });
      const { versionId } = await seedVersion(await seedDoc());
      expect((await sweeper.sweep()).published).toBe(0);
      expect(await inRedis(versionId)).toBe(false);
    });

    it("never publishes a version whose upload was not verified", async () => {
      const { sweeper } = await boot();
      const { versionId } = await seedVersion(await seedDoc(), 1, { uploadStatus: "awaiting_upload" });
      expect((await sweeper.sweep()).published).toBe(0);
      expect(await inRedis(versionId)).toBe(false);
    });

    it("end to end: flushed queue + running worker -> the sweeper's republish gets the document extracted", async () => {
      const { sweeper } = await boot({}, true);
      const { versionId } = await seedVersion(await seedDoc());
      await redis.flushall();
      await sweeper.sweep();
      await expect.poll(async () => (await version(versionId)).status, { timeout: 15_000, interval: 200 }).toBe("extracted");
      expect(await prisma.extractedValue.count({ where: { versionId } })).toBe(5);
    });
  });

  describe("lease heartbeat", () => {
    it("keeps a slow extraction's lease alive so another worker cannot steal it", async () => {
      const { orchestrator } = await boot({ EXTRACTION_LEASE_SECONDS: "1" });
      const { versionId, jobId } = await seedVersion(await seedDoc());
      llm.delayMs = 2500; // 2.5x the lease
      const first = orchestrator.run(versionId);
      await new Promise((r) => setTimeout(r, 1800)); // past the original lease expiry
      expect(await orchestrator.run(versionId)).toBe("skipped"); // a second worker finds a valid lease
      expect(await first).toBe("extracted");
      expect(llm.calls).toHaveLength(1);
      expect((await job(jobId)).attempts).toBe(1);
    });

    it("stops renewing once the extraction ends", async () => {
      const { orchestrator } = await boot({ EXTRACTION_LEASE_SECONDS: "1" });
      const { versionId, jobId } = await seedVersion(await seedDoc());
      await orchestrator.run(versionId);
      expect(await job(jobId)).toMatchObject({ status: "succeeded", leaseUntil: null });
      await new Promise((r) => setTimeout(r, 800));
      expect((await job(jobId)).leaseUntil).toBeNull();
    });
  });

  describe("versions of one document run in order", () => {
    it("a later version waits while an earlier one is unfinished, then runs once it is done", async () => {
      const { orchestrator } = await boot();
      const doc = await seedDoc();
      const v1 = await seedVersion(doc, 1);
      const v2 = await seedVersion(doc, 2, { pdf: invoiceV2Pdf }); // a real revision, so the model is asked again

      expect(await orchestrator.run(v2.versionId)).toBe("blocked");
      expect(llm.calls).toHaveLength(0);
      expect((await version(v2.versionId)).status).toBe("queued");

      expect(await orchestrator.run(v1.versionId)).toBe("extracted");
      expect(await inRedis(v2.versionId)).toBe(true); // finishing v1 woke v2 immediately
      expect(await orchestrator.run(v2.versionId)).toBe("extracted");
      expect(llm.calls).toHaveLength(2);
    });

    it("a later version is not blocked by an earlier one that failed", async () => {
      const { orchestrator } = await boot();
      const doc = await seedDoc();
      const v1 = await seedVersion(doc, 1);
      const v2 = await seedVersion(doc, 2);
      llm.reply = () => { throw new Error("boom"); };
      expect(await orchestrator.run(v1.versionId)).toBe("failed");
      llm.reply = goodInvoice;
      expect(await orchestrator.run(v2.versionId)).toBe("extracted");
    });

    it("is blocked while the earlier version is mid-extraction", async () => {
      const { orchestrator } = await boot();
      const doc = await seedDoc();
      const v1 = await seedVersion(doc, 1);
      const v2 = await seedVersion(doc, 2);
      llm.delayMs = 400;
      const running = orchestrator.run(v1.versionId);
      await new Promise((r) => setTimeout(r, 150));
      expect(await orchestrator.run(v2.versionId)).toBe("blocked");
      await running;
    });

    it("different documents never block each other", async () => {
      const { orchestrator } = await boot();
      const a = await seedVersion(await seedDoc(), 1);
      const b = await seedVersion(await seedDoc(), 1);
      llm.delayMs = 200;
      const outcomes = await Promise.all([orchestrator.run(a.versionId), orchestrator.run(b.versionId)]);
      expect(outcomes).toEqual(["extracted", "extracted"]);
    });

    it("the sweeper recovers a blocked version whose wake-up message was lost", async () => {
      const { orchestrator, sweeper } = await boot();
      const doc = await seedDoc();
      const v1 = await seedVersion(doc, 1);
      const v2 = await seedVersion(doc, 2);
      await orchestrator.run(v1.versionId);
      await redis.flushall(); // the wake-up for v2 disappears
      expect(await inRedis(v2.versionId)).toBe(false);
      await sweeper.sweep();
      expect(await inRedis(v2.versionId)).toBe(true);
    });
  });
});
