import { execSync } from "node:child_process";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import type { INestApplicationContext } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { PrismaClient, type ReviewAction } from "@app/db";
import { LocalStorageAdapter } from "@app/storage";
import { WorkerConfig } from "../src/config/worker-config";
import { ExtractionModule } from "../src/extraction/extraction.module";
import { ExtractionOrchestrator } from "../src/extraction/extraction-orchestrator";
import { LLM, type ExtractionPrompt } from "../src/llm/llm-provider";
import { ExtractionWorkerService } from "../src/queue/extraction-worker.service";
import { STORAGE } from "../src/storage.token";
import { resetDb } from "./helpers/db";
import { ensureDatabase, testDatabaseUrl } from "./helpers/env";
import { answer, FakeLlm, type Answer } from "./helpers/fake-llm";
import { makePdf } from "./helpers/make-pdf";

const url = testDatabaseUrl;
const FIXTURES = resolve(__dirname, "../../../fixtures/documents");
const fixture = (n: string) => readFileSync(join(FIXTURES, n));

/** A small invoice-like document. `over` replaces lines to simulate a revision. */
const INVOICE = ["ACME SUPPLY LLC", "Invoice Number: INV-1", "Issue Date: 2025-09-14", "Due Date: 2025-10-14", "Total Due: $5,230.29", "Thank you for your business"];
const lines = (over: Record<number, string> = {}) => INVOICE.map((l, i) => over[i] ?? l);

/** The "model": reads each field straight off the document text. Deterministic, like a very good LLM. */
function readInvoice(text: string): Answer {
  const find = (re: RegExp, map = (s: string) => s) => {
    const m = re.exec(text);
    return m ? { value: map(m[1]), evidence: m[0] } : { value: null, evidence: null, reason: "Not found" };
  };
  return [
    { field: "invoice_number", ...find(/Invoice Number: (\S+)/) },
    { field: "issue_date", ...find(/Issue Date: (\S+)/) },
    { field: "due_date", ...find(/Due Date: (\S+)/) },
    { field: "vendor_name", value: text.split("\n")[0].trim(), evidence: text.split("\n")[0].trim() },
    { field: "total_amount", ...find(/Total Due: \$([\d,.]+)/, (s) => s.replace(/,/g, "")) },
  ];
}
const documentText = (p: ExtractionPrompt) => p.user.split("<document>\n")[1].split("\n</document>")[0];

describe.skipIf(!url)("version carry-over (integration: real DB + generated PDFs)", () => {
  let prisma: PrismaClient;
  let storage: LocalStorageAdapter;
  let llm: FakeLlm;
  let app: INestApplicationContext | undefined;
  let orchestrator: ExtractionOrchestrator;
  let n = 0;
  let reviewerId: string;
  let secondReviewerId: string;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    await ensureDatabase(url!);
    execSync("pnpm exec prisma migrate deploy", { cwd: resolve(__dirname, "../../packages/db"), env: { ...process.env, DATABASE_URL: url }, stdio: "pipe" });
    prisma = new PrismaClient({ datasources: { db: { url } } });
    storage = new LocalStorageAdapter({ baseDir: mkdtempSync(join(tmpdir(), "carry-store-")), signingSecret: "s".repeat(40), publicBaseUrl: "http://x" });
  });

  beforeEach(async () => {
    await resetDb(prisma);
    reviewerId = (await prisma.user.create({ data: { email: "rev1@test.com", passwordHash: "x", role: "reviewer" } })).id;
    secondReviewerId = (await prisma.user.create({ data: { email: "rev2@test.com", passwordHash: "x", role: "reviewer" } })).id;
    llm = new FakeLlm((p) => answer(readInvoice(documentText(p))));
    const cfg = new WorkerConfig({ OPENAI_API_KEY: "k", OPENAI_MODEL: "m", SWEEP_INTERVAL_MS: "0", REDIS_URL: "redis://127.0.0.1:6380/9" } as NodeJS.ProcessEnv);
    app = await (
      await Test.createTestingModule({ imports: [ExtractionModule] })
        .overrideProvider(WorkerConfig).useValue(cfg)
        .overrideProvider(STORAGE).useValue(storage)
        .overrideProvider(LLM).useValue(llm)
        .overrideProvider(ExtractionWorkerService).useValue({})
        .compile()
    ).init();
    orchestrator = app.get(ExtractionOrchestrator);
  });

  afterEach(async () => {
    await app?.close();
    app = undefined;
  });
  afterAll(async () => prisma?.$disconnect());

  /** A new verified version (latest) with its file stored and a queued job, as the API leaves it. */
  async function addVersion(docId: string, versionNo: number, pdf: Buffer, type = "invoice") {
    const fileKey = `documents/${docId}/v${versionNo}-${++n}.pdf`;
    await storage.put(fileKey, pdf);
    if (!(await prisma.document.findUnique({ where: { id: docId } }))) await prisma.document.create({ data: { id: docId, type, title: docId } });
    const v = await prisma.documentVersion.create({ data: { documentId: docId, versionNo, filename: "f.pdf", fileKey, sizeBytes: pdf.length, uploadStatus: "verified", sha256: "x" } });
    await prisma.extractionJob.create({ data: { versionId: v.id } });
    await prisma.document.update({ where: { id: docId }, data: { latestVersionId: v.id } });
    return v.id;
  }

  const values = (versionId: string) => prisma.extractedValue.findMany({ where: { versionId }, orderBy: { field: "asc" }, include: { reviews: { orderBy: [{ createdAt: "desc" }, { id: "desc" }] } } });
  const byField = async (versionId: string) => Object.fromEntries((await values(versionId)).map((v) => [v.field, v]));
  const pendingFields = async (versionId: string) => (await values(versionId)).filter((v) => v.reviews.length === 0).map((v) => v.field).sort();
  const carriedFields = async (versionId: string) => (await values(versionId)).filter((v) => v.reviews[0]?.action === "carried_over").map((v) => v.field).sort();

  /** What a reviewer does in the UI: one review row per value, then the version goes live. */
  async function reviewAll(versionId: string, opts: { by?: string; actions?: Record<string, { action: ReviewAction; correctedValue?: string; note?: string }>; skip?: string[] } = {}) {
    for (const v of await values(versionId)) {
      if (opts.skip?.includes(v.field)) continue;
      const a = opts.actions?.[v.field] ?? { action: "approved" as const };
      await prisma.review.create({ data: { versionId, valueId: v.id, reviewerId: opts.by ?? reviewerId, action: a.action, correctedValue: a.correctedValue ?? null, note: a.note ?? null } });
    }
    const doc = await prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId } });
    if (!opts.skip?.length) await prisma.document.update({ where: { id: doc.documentId }, data: { liveVersionId: versionId } });
  }
  const live = async (docId: string) => (await prisma.document.findUniqueOrThrow({ where: { id: docId } })).liveVersionId;

  describe("the revised invoice from the brief (real fixture PDFs)", () => {
    it("leaves exactly the changed fields pending; everything else keeps its review", async () => {
      llm.reply = (p) => {
        const t = documentText(p);
        const vendor = t.split("\n")[0];
        const grab = (re: RegExp, f = (s: string) => s) => { const m = re.exec(t)!; return { value: f(m[1]), evidence: m[0] }; };
        return answer([
          { field: "invoice_number", ...grab(/Invoice Number: (\S+)/) },
          { field: "issue_date", ...grab(/Issue Date: (\S+)/) },
          { field: "due_date", ...grab(/Due Date: (\S+)/) },
          { field: "vendor_name", value: vendor, evidence: vendor },
          { field: "total_amount", ...grab(/Total Due: \$([\d,.]+)/, (s) => s.replace(/,/g, "")) },
        ]);
      };
      const v1 = await addVersion("doc-inv", 1, fixture("invoice-001.pdf"));
      expect(await orchestrator.run(v1)).toBe("extracted");
      expect(await pendingFields(v1)).toHaveLength(5); // nothing to carry from: it is the first version
      await reviewAll(v1);

      const v2 = await addVersion("doc-inv", 2, fixture("invoice-001.v2.pdf"));
      expect(await orchestrator.run(v2)).toBe("extracted");

      expect(await pendingFields(v2)).toEqual(["due_date", "total_amount"]);
      expect(await carriedFields(v2)).toEqual(["invoice_number", "issue_date", "vendor_name"]);
      const f = await byField(v2);
      expect(f.due_date.value).toBe("2025-11-13");
      expect(f.total_amount.value).toBe("6126.45");
      expect(llm.calls).toHaveLength(2); // a real extraction for each version
      expect(await live("doc-inv")).toBe(v1); // v2 is not live until its two changed values are reviewed
    });
  });

  describe("what is carried", () => {
    it("copies the review: same reviewer, a pointer to the original review, approval or correction with its note", async () => {
      const v1 = await addVersion("doc-a", 1, makePdf(INVOICE));
      await orchestrator.run(v1);
      await reviewAll(v1, { actions: { vendor_name: { action: "corrected", correctedValue: "ACME SUPPLY INC", note: "legal name" } } });

      const v2 = await addVersion("doc-a", 2, makePdf(lines({ 3: "Due Date: 2025-11-13" })));
      await orchestrator.run(v2);

      const f2 = await byField(v2);
      const f1 = await byField(v1);
      expect(f2.vendor_name.reviews[0]).toMatchObject({ action: "carried_over", correctedValue: "ACME SUPPLY INC", note: "legal name", reviewerId, carriedFromReviewId: f1.vendor_name.reviews[0].id, versionId: v2 });
      expect(f2.invoice_number.reviews[0]).toMatchObject({ action: "carried_over", correctedValue: null, reviewerId, carriedFromReviewId: f1.invoice_number.reviews[0].id });
      expect(f2.due_date.reviews).toHaveLength(0);
    });

    it("keeps the original reviewer's name even when a second reviewer later changed the review", async () => {
      const v1 = await addVersion("doc-b", 1, makePdf(INVOICE));
      await orchestrator.run(v1);
      await reviewAll(v1);
      const target = (await byField(v1)).total_amount;
      await prisma.review.create({ data: { versionId: v1, valueId: target.id, reviewerId: secondReviewerId, action: "corrected", correctedValue: "5300.00" } });

      const v2 = await addVersion("doc-b", 2, makePdf(INVOICE.concat("Extra line"))); // different text, same evidence
      await orchestrator.run(v2);
      expect((await byField(v2)).total_amount.reviews[0]).toMatchObject({ action: "carried_over", reviewerId: secondReviewerId, correctedValue: "5300.00" }); // the newest review wins
    });

    it("every changed value links to the previous version's value, so its review can be shown beside it", async () => {
      const v1 = await addVersion("doc-c", 1, makePdf(INVOICE));
      await orchestrator.run(v1);
      await reviewAll(v1);
      const v2 = await addVersion("doc-c", 2, makePdf(lines({ 4: "Total Due: $6,126.45" })));
      await orchestrator.run(v2);
      const f1 = await byField(v1);
      const f2 = await byField(v2);
      expect(f2.total_amount.prevValueId).toBe(f1.total_amount.id); // changed
      expect(f2.invoice_number.prevValueId).toBe(f1.invoice_number.id); // carried
    });

    it("nothing from the old version is touched: its values and reviews are intact", async () => {
      const v1 = await addVersion("doc-d", 1, makePdf(INVOICE));
      await orchestrator.run(v1);
      await reviewAll(v1);
      const before = JSON.stringify(await values(v1));
      const v2 = await addVersion("doc-d", 2, makePdf(lines({ 4: "Total Due: $1.00" })));
      await orchestrator.run(v2);
      expect(JSON.stringify(await values(v1))).toBe(before);
      expect(await prisma.review.count({ where: { versionId: v1 } })).toBe(5);
    });
  });

  describe("what is not carried", () => {
    it("values that were never reviewed stay pending", async () => {
      const v1 = await addVersion("doc-e", 1, makePdf(INVOICE));
      await orchestrator.run(v1);
      await reviewAll(v1, { skip: ["total_amount", "due_date"] });
      const v2 = await addVersion("doc-e", 2, makePdf(INVOICE.concat("More")));
      await orchestrator.run(v2);
      expect(await pendingFields(v2)).toEqual(["due_date", "total_amount"]);
    });

    it("gaps are always pending again, even if a reviewer had confirmed them missing", async () => {
      const noTotal = INVOICE.filter((l) => !l.startsWith("Total"));
      const v1 = await addVersion("doc-f", 1, makePdf(noTotal));
      await orchestrator.run(v1);
      expect((await byField(v1)).total_amount.isGap).toBe(true);
      await reviewAll(v1);
      const v2 = await addVersion("doc-f", 2, makePdf(noTotal.concat("Footer"))); // still no total
      await orchestrator.run(v2);
      expect(await pendingFields(v2)).toEqual(["total_amount"]);
      expect((await byField(v2)).total_amount.prevValueId).not.toBeNull();
    });

    it("the same evidence producing a different value is a change", async () => {
      const v1 = await addVersion("doc-g", 1, makePdf(INVOICE));
      await orchestrator.run(v1);
      await reviewAll(v1);
      llm.reply = (p) => answer(readInvoice(documentText(p)).map((a) => (a.field === "issue_date" ? { ...a, value: "2025-09-15" } : a)));
      const v2 = await addVersion("doc-g", 2, makePdf(INVOICE.concat("Footer")));
      await orchestrator.run(v2);
      expect(await pendingFields(v2)).toEqual(["issue_date"]);
    });

    it("a first version has nothing to carry from", async () => {
      const v1 = await addVersion("doc-h", 1, makePdf(INVOICE));
      await orchestrator.run(v1);
      expect(await carriedFields(v1)).toEqual([]);
      expect((await values(v1)).every((v) => v.prevValueId === null)).toBe(true);
    });

    it("compares against the most recent version that finished extracting, skipping failed ones", async () => {
      const v1 = await addVersion("doc-i", 1, makePdf(INVOICE));
      await orchestrator.run(v1);
      await reviewAll(v1);
      const v2 = await addVersion("doc-i", 2, makePdf(lines({ 3: "Due Date: 2025-12-01" }))); // different text, so the model is asked (and fails)
      llm.reply = () => { throw new Error("boom"); };
      expect(await orchestrator.run(v2)).toBe("failed");
      llm.reply = (p) => answer(readInvoice(documentText(p)));
      const v3 = await addVersion("doc-i", 3, makePdf(INVOICE.concat("Footer")));
      expect(await orchestrator.run(v3)).toBe("extracted");
      expect(await carriedFields(v3)).toHaveLength(5);
    });
  });

  describe("the text shifts around but the content does not", () => {
    it("re-flowed text (extra blank lines) keeps every review and the version goes live straight away", async () => {
      const v1 = await addVersion("doc-j", 1, makePdf(INVOICE));
      await orchestrator.run(v1);
      await reviewAll(v1);
      // an added sentence makes the text differ, so this is a real re-extraction; the quoted evidence is untouched
      const v2 = await addVersion("doc-j", 2, makePdf(["ACME SUPPLY LLC", "Invoice Number: INV-1", "Issue Date: 2025-09-14", "Due Date: 2025-10-14", "Total Due: $5,230.29", "Thank you for your business", "Payments by ACH"], { 1: 3, 4: 2 }));
      expect(await orchestrator.run(v2)).toBe("extracted");
      expect(await carriedFields(v2)).toHaveLength(5);
      expect(await pendingFields(v2)).toEqual([]);
      expect(await live("doc-j")).toBe(v2); // nothing left to review
      expect(llm.calls).toHaveLength(2);
    });

    it("an evidence quote that now wraps across two lines still counts as unchanged", async () => {
      const v1 = await addVersion("doc-k", 1, makePdf(INVOICE));
      await orchestrator.run(v1);
      await reviewAll(v1);
      const wrapped = ["ACME SUPPLY LLC", "Invoice Number:", "INV-1", "Issue Date: 2025-09-14", "Due Date: 2025-10-14", "Total Due:", "$5,230.29", "Brand new sentence here"];
      const v2 = await addVersion("doc-k", 2, makePdf(wrapped));
      llm.reply = (p) => {
        const t = documentText(p);
        const g = (re: RegExp, f = (s: string) => s) => { const m = re.exec(t)!; return { value: f(m[1]), evidence: m[0] }; };
        return answer([
          { field: "invoice_number", ...g(/Invoice Number:\s+(\S+)/) },
          { field: "issue_date", ...g(/Issue Date: (\S+)/) },
          { field: "due_date", ...g(/Due Date: (\S+)/) },
          { field: "vendor_name", value: "ACME SUPPLY LLC", evidence: "ACME SUPPLY LLC" },
          { field: "total_amount", ...g(/Total Due:\s+\$([\d,.]+)/, (s) => s.replace(/,/g, "")) },
        ]);
      };
      await orchestrator.run(v2);
      expect(await carriedFields(v2)).toHaveLength(5);
    });
  });

  describe("identical documents (layout changes only)", () => {
    it("skips the model, copies the values, and still sends them to review", async () => {
      const v1 = await addVersion("doc-l", 1, makePdf(INVOICE));
      await orchestrator.run(v1);
      await reviewAll(v1);
      const callsBefore = llm.calls.length;

      const v2 = await addVersion("doc-l", 2, makePdf(INVOICE, { 0: 4, 2: 1, 3: 2 })); // same words, different positions
      expect(await orchestrator.run(v2)).toBe("extracted");

      expect(llm.calls).toHaveLength(callsBefore); // the model was not asked again
      const f2 = await byField(v2);
      const f1 = await byField(v1);
      expect(Object.keys(f2).sort()).toEqual(Object.keys(f1).sort());
      for (const field of Object.keys(f1)) {
        expect(f2[field]).toMatchObject({ value: f1[field].value, evidence: f1[field].evidence, evidenceHash: f1[field].evidenceHash, prevValueId: f1[field].id });
        expect(f2[field].reviews).toHaveLength(0); // review is still required
      }
      expect(await live("doc-l")).toBe(v1); // not live until reviewed
      const v2row = await prisma.documentVersion.findUniqueOrThrow({ where: { id: v2 } });
      for (const v of Object.values(f2)) expect(v2row.parsedText!.slice(v.evidenceStart!, v.evidenceEnd!).replace(/\s+/g, " ")).toBe(v.evidence!.replace(/\s+/g, " "));
      const run = await prisma.extractionRun.findFirstOrThrow({ where: { versionId: v2 } });
      expect(run).toMatchObject({ provider: "carry-over", model: "identical-text" });
    });

    it("a version identical to an unreviewed one is copied too, with everything pending", async () => {
      const v1 = await addVersion("doc-m", 1, makePdf(INVOICE));
      await orchestrator.run(v1);
      const v2 = await addVersion("doc-m", 2, makePdf(INVOICE, { 2: 2 }));
      await orchestrator.run(v2);
      expect(await pendingFields(v2)).toHaveLength(5);
      expect(llm.calls).toHaveLength(1);
    });

    it("gaps are copied as gaps with their reason", async () => {
      const noTotal = INVOICE.filter((l) => !l.startsWith("Total"));
      const v1 = await addVersion("doc-n", 1, makePdf(noTotal));
      await orchestrator.run(v1);
      const v2 = await addVersion("doc-n", 2, makePdf(noTotal, { 1: 2 }));
      await orchestrator.run(v2);
      expect((await byField(v2)).total_amount).toMatchObject({ isGap: true, value: null, gapReason: "Not found" });
    });
  });

  describe("the live pointer", () => {
    it("moves to a new version only once nothing is left to review (here: every value carried)", async () => {
      const v1 = await addVersion("doc-o", 1, makePdf(INVOICE));
      await orchestrator.run(v1);
      await reviewAll(v1);
      const v2 = await addVersion("doc-o", 2, makePdf(INVOICE.concat("Footer")));
      await orchestrator.run(v2);
      expect(await live("doc-o")).toBe(v2);
    });

    it("a version with changed values does not take over", async () => {
      const v1 = await addVersion("doc-p", 1, makePdf(INVOICE));
      await orchestrator.run(v1);
      await reviewAll(v1);
      const v2 = await addVersion("doc-p", 2, makePdf(lines({ 3: "Due Date: 2026-01-01" })));
      await orchestrator.run(v2);
      expect(await live("doc-p")).toBe(v1);
    });

    it("never goes live when no value was extracted", async () => {
      const v1 = await addVersion("doc-q", 1, makePdf(INVOICE));
      await orchestrator.run(v1);
      expect(await live("doc-q")).toBeNull();
    });
  });
});
