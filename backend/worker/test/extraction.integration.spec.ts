import { execSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { INestApplicationContext } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { Queue } from "bullmq";
import IORedis from "ioredis";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { EXTRACTION_QUEUE, extractionJobId } from "@app/contracts";
import { PrismaClient } from "@app/db";
import { LocalStorageAdapter } from "@app/storage";
import { WorkerConfig } from "../src/config/worker-config";
import { ExtractionModule } from "../src/extraction/extraction.module";
import { ExtractionOrchestrator } from "../src/extraction/extraction-orchestrator";
import { ExtractionWriter } from "../src/extraction/extraction-writer";
import { LLM } from "../src/llm/llm-provider";
import { ExtractionWorkerService } from "../src/queue/extraction-worker.service";
import { STORAGE } from "../src/storage.token";
import { answer, FakeLlm } from "./helpers/fake-llm";
import { ensureDatabase, testDatabaseUrl, testRedisUrl } from "./helpers/env";
import { resetDb } from "./helpers/db";

const url = testDatabaseUrl;
const redisUrl = testRedisUrl;
const FIXTURES = resolve(__dirname, "../../../fixtures/documents");
const pdf = (name: string) => readFileSync(join(FIXTURES, name));

const goodInvoice = () =>
  answer([
    { field: "invoice_number", value: "INV-2025-0847", evidence: "Invoice Number: INV-2025-0847" },
    { field: "issue_date", value: "2025-09-14", evidence: "Issue Date: 2025-09-14" },
    { field: "due_date", value: "2025-10-14", evidence: "Due Date: 2025-10-14" },
    { field: "vendor_name", value: "MERIDIAN OFFICE SUPPLIES LLC", evidence: "MERIDIAN OFFICE SUPPLIES LLC" },
    { field: "total_amount", value: "5230.29", evidence: "Total Due: $5,230.29" },
  ]);

describe.skipIf(!url)("extraction (integration: Postgres + Redis + real PDFs + fake LLM)", () => {
  let prisma: PrismaClient;
  let storage: LocalStorageAdapter;
  let llm: FakeLlm;
  let app: INestApplicationContext;
  let orchestrator: ExtractionOrchestrator;
  let n = 0;

  const config = () => new WorkerConfig({ REDIS_URL: redisUrl, OPENAI_API_KEY: "test-key", OPENAI_MODEL: "test-model", EXTRACTION_LEASE_SECONDS: "300", SWEEP_INTERVAL_MS: "0" } as NodeJS.ProcessEnv);

  async function boot(withQueueWorker = false) {
    const builder = Test.createTestingModule({ imports: [ExtractionModule] })
      .overrideProvider(WorkerConfig).useValue(config())
      .overrideProvider(STORAGE).useValue(storage)
      .overrideProvider(LLM).useValue(llm);
    if (!withQueueWorker) builder.overrideProvider(ExtractionWorkerService).useValue({});
    const ref = await builder.compile();
    const a = await ref.init();
    return a;
  }

  /** A verified version with its file in storage and a queued job, as the API leaves it. */
  async function seedVersion(type: string, file: string | Buffer, docId = `doc-test-${++n}`) {
    const data = typeof file === "string" ? pdf(file) : file;
    const fileKey = `documents/${docId}/v1-${n}.pdf`;
    await storage.put(fileKey, data);
    await prisma.document.create({ data: { id: docId, type, title: docId } });
    const version = await prisma.documentVersion.create({
      data: { documentId: docId, versionNo: 1, filename: "f.pdf", fileKey, sizeBytes: data.length, uploadStatus: "verified", sha256: "x" },
    });
    const job = await prisma.extractionJob.create({ data: { versionId: version.id } });
    return { docId, versionId: version.id, jobId: job.id };
  }

  const values = (versionId: string) => prisma.extractedValue.findMany({ where: { versionId }, orderBy: { field: "asc" } });

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    await ensureDatabase(url!);
    execSync("pnpm exec prisma migrate deploy", { cwd: resolve(__dirname, "../../packages/db"), env: { ...process.env, DATABASE_URL: url }, stdio: "pipe" });
    prisma = new PrismaClient({ datasources: { db: { url } } });
    storage = new LocalStorageAdapter({ baseDir: mkdtempSync(join(tmpdir(), "worker-store-")), signingSecret: "s".repeat(40), publicBaseUrl: "http://x" });
    llm = new FakeLlm(goodInvoice);
    app = await boot();
    orchestrator = app.get(ExtractionOrchestrator);
  });

  beforeEach(async () => {
    await resetDb(prisma);
    llm.calls.length = 0;
    llm.delayMs = 0;
    llm.reply = goodInvoice;
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
  });

  it("extracts an invoice: values with verbatim evidence, parsed text, run record, statuses", async () => {
    const { versionId, jobId } = await seedVersion("invoice", "invoice-001.pdf");
    expect(await orchestrator.run(versionId)).toBe("extracted");

    const version = await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } });
    expect(version).toMatchObject({ status: "extracted", error: null });
    expect(version.parsedText).toContain("Invoice Number: INV-2025-0847");
    expect(version.textHash).toMatch(/^[0-9a-f]{64}$/);

    const vals = await values(versionId);
    expect(vals.map((v) => v.field)).toEqual(["due_date", "invoice_number", "issue_date", "total_amount", "vendor_name"]);
    expect(vals.every((v) => !v.isGap && v.value && v.evidence)).toBe(true);
    for (const v of vals) expect(version.parsedText!.slice(v.evidenceStart!, v.evidenceEnd!)).toBe(v.evidence);
    expect(vals.find((v) => v.field === "total_amount")).toMatchObject({ value: "5230.29", evidence: "Total Due: $5,230.29" });

    expect(await prisma.extractionJob.findUniqueOrThrow({ where: { id: jobId } })).toMatchObject({ status: "succeeded", attempts: 1, leaseUntil: null });
    const run = await prisma.extractionRun.findFirstOrThrow({ where: { versionId } });
    expect(run).toMatchObject({ provider: "fake", model: "fake-1", error: null });
    expect(run.prompt).toContain("invoice_number (string)");
    expect(run.prompt).toContain("Invoice Number: INV-2025-0847"); // the document text the model saw
    expect(JSON.parse(run.rawResponse!).values).toHaveLength(5);
  });

  it("stores a field the model could not find as a gap with its reason (market report has no median income)", async () => {
    const { versionId } = await seedVersion("market_report", "market-report-excerpt-001.pdf");
    llm.reply = () =>
      answer([
        { field: "report_quarter", value: "Q3 2025", evidence: "Reporting Period: Q3 2025" },
        { field: "market_area", value: "Eastport-Harborview Submarket", evidence: "Market Area: Eastport-Harborview Submarket" },
        { field: "vacancy_rate", value: "4.2", evidence: "vacancy rate declined to 4.2%" },
        { field: "average_rent_1br", value: "1985", evidence: "one-bedroom unit reached $1,985 per month" },
        { field: "year_over_year_rent_growth", value: "3.8", evidence: "year-over-year increase of 3.8%" },
        { field: "median_household_income", value: null, evidence: null, reason: "The excerpt does not mention household income" },
      ]);
    expect(await orchestrator.run(versionId)).toBe("extracted");
    const vals = await values(versionId);
    expect(vals).toHaveLength(6);
    expect(vals.filter((v) => v.isGap).map((v) => v.field)).toEqual(["median_household_income"]);
    expect(vals.find((v) => v.isGap)).toMatchObject({ value: null, evidence: null, gapReason: "The excerpt does not mention household income" });
  });

  it("handles evidence that spans a line break in the PDF", async () => {
    const { versionId } = await seedVersion("lease", "lease-excerpt-001.pdf");
    llm.reply = () =>
      answer([
        { field: "tenant_name", value: "Dana Okafor", evidence: 'Residential LP ("Landlord") and Dana Okafor ("Tenant")' },
        { field: "monthly_rent", value: "2350.00", evidence: "monthly rent of $2,350.00" },
        { field: "security_deposit", value: "3525.00", evidence: "the sum of $3,525.00 as a security deposit" },
        { field: "lease_start", value: "2025-03-01", evidence: "commencing on March 1, 2025" },
        { field: "term_months", value: "24", evidence: "twenty-four (24)\nmonths" },
      ]);
    await orchestrator.run(versionId);
    const vals = await values(versionId);
    expect(vals.filter((v) => v.isGap)).toEqual([]);
    expect(vals.find((v) => v.field === "term_months")!.evidence).toBe("twenty-four (24)\nmonths"); // original passage kept
  });

  it("never keeps hallucinated evidence or an unsupported number: both become gaps", async () => {
    const { versionId } = await seedVersion("invoice", "invoice-001.pdf");
    llm.reply = () =>
      answer([
        { field: "invoice_number", value: "INV-0000", evidence: "Invoice Number: INV-0000" }, // quote not in document
        { field: "issue_date", value: "2025-09-14", evidence: "Issue Date: 2025-09-14" }, // fine
        { field: "due_date", value: "2025-10-14", evidence: "Due Date: 2025-10-14" },
        { field: "vendor_name", value: "ACME", evidence: "MERIDIAN OFFICE SUPPLIES LLC" }, // real quote
        { field: "total_amount", value: "9999.99", evidence: "Total Due: $5,230.29" }, // real quote, wrong number
      ]);
    expect(await orchestrator.run(versionId)).toBe("extracted");
    const byField = Object.fromEntries((await values(versionId)).map((v) => [v.field, v]));
    expect(byField.invoice_number).toMatchObject({ isGap: true, value: null });
    expect(byField.invoice_number.gapReason).toMatch(/not found verbatim/);
    expect(byField.total_amount).toMatchObject({ isGap: true, value: null });
    expect(byField.total_amount.gapReason).toMatch(/not supported/);
    expect(byField.issue_date.isGap).toBe(false);
  });

  describe("failure is a state", () => {
    it("an LLM error leaves the version failed and retryable, with the error stored and keys redacted", async () => {
      const { versionId, jobId } = await seedVersion("invoice", "invoice-001.pdf");
      llm.reply = () => { throw new Error("401 bad key sk-live-abcdefghijkl1234"); };
      expect(await orchestrator.run(versionId)).toBe("failed");
      const v = await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } });
      expect(v.status).toBe("failed");
      expect(v.error).toContain("401 bad key");
      expect(v.error).not.toContain("abcdefghijkl");
      expect(await prisma.extractionJob.findUniqueOrThrow({ where: { id: jobId } })).toMatchObject({ status: "failed", leaseUntil: null });
      expect(await values(versionId)).toHaveLength(0);
      expect((await prisma.extractionRun.findFirstOrThrow({ where: { versionId } })).error).toContain("401 bad key");
    });

    it("a retry (job and version reset to queued) completes and leaves exactly one value per field", async () => {
      const { versionId, jobId } = await seedVersion("invoice", "invoice-001.pdf");
      llm.reply = () => { throw new Error("boom"); };
      await orchestrator.run(versionId);
      llm.reply = goodInvoice;
      await prisma.$transaction([
        prisma.extractionJob.update({ where: { id: jobId }, data: { status: "queued", attempts: 0, error: null } }),
        prisma.documentVersion.update({ where: { id: versionId }, data: { status: "queued", error: null } }),
      ]);
      expect(await orchestrator.run(versionId)).toBe("extracted");
      expect(await values(versionId)).toHaveLength(5);
      expect(await prisma.extractionRun.count({ where: { versionId } })).toBe(2); // both attempts are debuggable
    });

    it.each([
      ["invalid JSON from the model", () => "Sorry, I cannot help", /not valid JSON/],
      ["a reply of the wrong shape", () => JSON.stringify({ values: "nope" }), /expected shape/],
    ])("%s -> failed", async (_n, reply, msg) => {
      const { versionId } = await seedVersion("invoice", "invoice-001.pdf");
      llm.reply = reply;
      expect(await orchestrator.run(versionId)).toBe("failed");
      expect((await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } })).error).toMatch(msg);
      expect((await prisma.extractionRun.findFirstOrThrow({ where: { versionId } })).rawResponse).toBeTruthy(); // raw reply kept for debugging
    });

    it("a file that is not a readable PDF fails without calling the LLM", async () => {
      const { versionId } = await seedVersion("invoice", Buffer.from("%PDF-1.4 garbage %%EOF"));
      expect(await orchestrator.run(versionId)).toBe("failed");
      expect((await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } })).error).toMatch(/Could not read PDF/);
      expect(llm.calls).toHaveLength(0);
    });

    it("an unknown document type fails visibly instead of hanging in extracting", async () => {
      const { versionId } = await seedVersion("poem", "invoice-001.pdf");
      expect(await orchestrator.run(versionId)).toBe("failed");
      expect((await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } })).status).toBe("failed");
    });
  });

  describe("running the same version twice never duplicates work or values", () => {
    it("a second run after success is skipped and does not call the LLM", async () => {
      const { versionId } = await seedVersion("invoice", "invoice-001.pdf");
      expect(await orchestrator.run(versionId)).toBe("extracted");
      expect(await orchestrator.run(versionId)).toBe("skipped");
      expect(llm.calls).toHaveLength(1);
      expect(await values(versionId)).toHaveLength(5);
    });

    it("five concurrent runs: one wins, the rest skip, one LLM call, five values", async () => {
      const { versionId } = await seedVersion("invoice", "invoice-001.pdf");
      llm.delayMs = 150;
      const outcomes = await Promise.all([1, 2, 3, 4, 5].map(() => orchestrator.run(versionId)));
      expect(outcomes.filter((o) => o === "extracted")).toHaveLength(1);
      expect(outcomes.filter((o) => o === "skipped")).toHaveLength(4);
      expect(llm.calls).toHaveLength(1);
      expect(await values(versionId)).toHaveLength(5);
    });

    it("the writer is idempotent: completing twice writes nothing the second time", async () => {
      const { versionId, jobId } = await seedVersion("invoice", "invoice-001.pdf");
      await orchestrator.run(versionId);
      const writer = app.get(ExtractionWriter);
      const again = [{ field: "invoice_number", value: "DIFFERENT", evidence: "x", evidenceStart: 0, evidenceEnd: 1, evidenceHash: "h", isGap: false, gapReason: null }];
      expect(await writer.complete(versionId, jobId, again)).toBe(false);
      expect(await writer.fail(versionId, jobId, "late failure")).toBe(false); // a stale worker cannot flip a finished version
      expect((await values(versionId)).find((v) => v.field === "invoice_number")!.value).toBe("INV-2025-0847");
      expect((await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } })).status).toBe("extracted");
    });
  });

  describe("job leases", () => {
    it("does not take a job whose lease is still valid (another worker is on it)", async () => {
      const { versionId, jobId } = await seedVersion("invoice", "invoice-001.pdf");
      await prisma.extractionJob.update({ where: { id: jobId }, data: { status: "running", leaseUntil: new Date(Date.now() + 60_000) } });
      expect(await orchestrator.run(versionId)).toBe("skipped");
      expect(llm.calls).toHaveLength(0);
    });

    it("takes over a job whose lease expired (crashed worker) and finishes it", async () => {
      const { versionId, jobId } = await seedVersion("invoice", "invoice-001.pdf");
      await prisma.extractionJob.update({ where: { id: jobId }, data: { status: "running", attempts: 1, leaseUntil: new Date(Date.now() - 1000) } });
      await prisma.documentVersion.update({ where: { id: versionId }, data: { status: "extracting" } });
      expect(await orchestrator.run(versionId)).toBe("extracted");
      expect(await prisma.extractionJob.findUniqueOrThrow({ where: { id: jobId } })).toMatchObject({ status: "succeeded", attempts: 2 });
    });

    it("sets a lease while running", async () => {
      const { versionId, jobId } = await seedVersion("invoice", "invoice-001.pdf");
      let leaseDuring: Date | null = null;
      llm.reply = async () => {
        leaseDuring = (await prisma.extractionJob.findUniqueOrThrow({ where: { id: jobId } })).leaseUntil;
        return goodInvoice();
      };
      await orchestrator.run(versionId);
      expect(leaseDuring).toBeInstanceOf(Date);
      expect(leaseDuring!.getTime()).toBeGreaterThan(Date.now());
    });
  });

  it("skips an unknown version id without throwing", async () => {
    expect(await orchestrator.run("00000000-0000-0000-0000-000000000000")).toBe("skipped");
  });

  describe("through the real BullMQ queue", () => {
    it("a job published to Redis is picked up by the worker and extracted", async () => {
      const queueApp = await boot(true);
      const connection = new IORedis(redisUrl, { maxRetriesPerRequest: null });
      const queue = new Queue(EXTRACTION_QUEUE, { connection });
      try {
        await queue.obliterate({ force: true });
        const { versionId } = await seedVersion("invoice", "invoice-001.pdf");
        await queue.add("extract", { versionId }, { jobId: extractionJobId(versionId), removeOnComplete: true });
        await expect.poll(async () => (await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } })).status, { timeout: 15_000, interval: 200 }).toBe("extracted");
        expect(await values(versionId)).toHaveLength(5);
      } finally {
        await queue.close();
        connection.disconnect();
        await queueApp.close();
      }
    });
  });
});
