import { execSync } from "node:child_process";
import { resolve } from "node:path";
import type { INestApplication } from "@nestjs/common";
import { Test } from "@nestjs/testing";
import request from "supertest";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { documentDetailSchema, documentListSchema, progressSchema, reviewResponseSchema, versionDetailSchema, versionSummarySchema, versionTextSchema } from "@app/contracts";
import { PrismaClient, Role, hashPassword } from "@app/db";
import { AppModule } from "../src/app.module";
import { configureApp } from "../src/configure-app";
import { ensureDatabase, testDatabaseUrl } from "./helpers/env";
import { resetDb } from "./helpers/db";

const url = testDatabaseUrl;
const PASSWORD = "correct-horse-battery";
const TEXT = "Invoice Number: INV-1\nIssue Date: 2025-09-14\nDue Date: 2025-10-14\nVENDOR LLC\nTotal Due: $5,230.29";
const FIELDS: Array<[string, string | null, string | null]> = [
  ["invoice_number", "INV-1", "Invoice Number: INV-1"],
  ["issue_date", "2025-09-14", "Issue Date: 2025-09-14"],
  ["due_date", "2025-10-14", "Due Date: 2025-10-14"],
  ["vendor_name", "VENDOR LLC", "VENDOR LLC"],
  ["total_amount", null, null], // a gap
];

describe.skipIf(!url)("review & read API (integration)", () => {
  let app: INestApplication;
  let prisma: PrismaClient;
  let n = 0;

  beforeAll(async () => {
    process.env.DATABASE_URL = url;
    await ensureDatabase(url!);
    execSync("pnpm exec prisma migrate deploy", { cwd: resolve(__dirname, "../../packages/db"), env: { ...process.env, DATABASE_URL: url }, stdio: "pipe" });
    prisma = new PrismaClient({ datasources: { db: { url } } });
    Object.assign(process.env, { UPLOAD_SWEEP_INTERVAL_MS: "0" });
    const ref = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = ref.createNestApplication();
    configureApp(app);
    await app.init();
  });

  beforeEach(async () => {
    await resetDb(prisma);
    const passwordHash = await hashPassword(PASSWORD);
    for (const role of [Role.creator, Role.reviewer, Role.read_only]) await prisma.user.create({ data: { email: `${role}@test.com`, role, passwordHash } });
    await prisma.user.create({ data: { email: "second@test.com", role: Role.reviewer, passwordHash } });
  });

  afterAll(async () => {
    await app?.close();
    await prisma?.$disconnect();
  });

  const as = async (who: string) => {
    const a = request.agent(app.getHttpServer());
    await a.post("/auth/login").send({ email: who.includes("@") ? who : `${who}@test.com`, password: PASSWORD }).expect(200);
    return a;
  };

  /** A document whose latest version has been extracted, as the worker leaves it. */
  async function seed(opts: { docId?: string; versionNo?: number; status?: "extracted" | "failed" | "queued" | "extracting"; uploadStatus?: "verified" | "rejected" | "awaiting_upload"; latest?: boolean; createdAt?: Date } = {}) {
    const docId = opts.docId ?? `doc-rev-${++n}`;
    const versionNo = opts.versionNo ?? 1;
    const status = opts.status ?? "extracted";
    const existing = await prisma.document.findUnique({ where: { id: docId } });
    if (!existing) await prisma.document.create({ data: { id: docId, type: "invoice", title: `Title ${docId}`, createdAt: opts.createdAt } });
    const version = await prisma.documentVersion.create({
      data: { documentId: docId, versionNo, filename: `f${versionNo}.pdf`, fileKey: `k/${docId}/${versionNo}`, sizeBytes: 1234, uploadStatus: opts.uploadStatus ?? "verified", status, parsedText: TEXT, error: status === "failed" ? "LLM exploded" : null },
    });
    if (status === "extracted") {
      for (const [field, value, evidence] of FIELDS) {
        const at = evidence ? TEXT.indexOf(evidence) : null;
        await prisma.extractedValue.create({
          data: { versionId: version.id, field, value, evidence, evidenceStart: at, evidenceEnd: at === null ? null : at + evidence!.length, isGap: value === null, gapReason: value === null ? "Not found in the document" : null },
        });
      }
    }
    if (opts.latest !== false && opts.uploadStatus !== "awaiting_upload") await prisma.document.update({ where: { id: docId }, data: { latestVersionId: version.id } });
    return { docId, versionId: version.id };
  }

  const valueId = async (versionId: string, field: string) => (await prisma.extractedValue.findFirstOrThrow({ where: { versionId, field } })).id;
  const review = async (who: string, versionId: string, field: string, body: object) => (await as(who)).post(`/values/${await valueId(versionId, field)}/review`).send(body);
  const approveAll = async (versionId: string, who = "reviewer") => {
    const out = [];
    for (const [field] of FIELDS) out.push(await review(who, versionId, field, { action: "approve" }));
    return out;
  };

  describe("authorization", () => {
    it("anonymous callers get 401 on every read and review route", async () => {
      const s = request(app.getHttpServer());
      for (const path of ["/documents", "/documents/x", "/documents/x/versions", "/documents/x/progress", "/versions/00000000-0000-0000-0000-000000000000", "/versions/00000000-0000-0000-0000-000000000000/text"]) {
        expect((await s.get(path)).status, path).toBe(401);
      }
      expect((await s.post("/values/00000000-0000-0000-0000-000000000000/review").send({ action: "approve" })).status).toBe(401);
    });

    it.each(["creator", "reviewer", "read_only"])("%s can read documents, versions, text and progress", async (who) => {
      const { docId, versionId } = await seed();
      const a = await as(who);
      for (const path of ["/documents", `/documents/${docId}`, `/documents/${docId}/versions`, `/documents/${docId}/progress`, `/versions/${versionId}`, `/versions/${versionId}/text`]) {
        expect((await a.get(path)).status, `${who} ${path}`).toBe(200);
      }
    });

    it.each([["creator", 200], ["reviewer", 200], ["read_only", 403]] as const)("%s POST /values/:id/review -> %s", async (who, status) => {
      const { versionId } = await seed();
      expect((await review(who, versionId, "invoice_number", { action: "approve" })).status).toBe(status);
      expect(await prisma.review.count()).toBe(status === 200 ? 1 : 0);
    });
  });

  describe("reading documents (responses match the shared contract)", () => {
    it("lists documents newest first with the current version, status and progress", async () => {
      const old = await seed({ createdAt: new Date("2026-01-01") });
      const fresh = await seed({ createdAt: new Date("2026-02-01") });
      await review("reviewer", fresh.versionId, "invoice_number", { action: "approve" });
      const res = await (await as("read_only")).get("/documents").expect(200);
      const body = documentListSchema.parse(res.body);
      expect(body.total).toBe(2);
      expect(body.items.map((d) => d.id)).toEqual([fresh.docId, old.docId]);
      expect(body.items[0].currentVersion).toMatchObject({ versionNo: 1, status: "extracted", isLatest: true, isLive: false, progress: { total: 5, approved: 1, pending: 4, corrected: 0, carriedOver: 0 } });
      expect(body.items[0].liveVersionNo).toBeNull();
    });

    it("paginates and validates the query", async () => {
      for (let i = 0; i < 5; i++) await seed({ createdAt: new Date(2026, 0, i + 1) });
      const a = await as("read_only");
      const page = documentListSchema.parse((await a.get("/documents?limit=2&offset=2").expect(200)).body);
      expect(page).toMatchObject({ total: 5, limit: 2, offset: 2 });
      expect(page.items).toHaveLength(2);
      await a.get("/documents?limit=0").expect(400);
      await a.get("/documents?limit=1000").expect(400);
      await a.get("/documents?offset=-1").expect(400);
    });

    it("returns the detail: values in catalog order, gaps with reasons, evidence offsets", async () => {
      const { docId } = await seed();
      const detail = documentDetailSchema.parse((await (await as("read_only")).get(`/documents/${docId}`).expect(200)).body);
      expect(detail.values.map((v) => v.field)).toEqual(["invoice_number", "issue_date", "due_date", "vendor_name", "total_amount"]);
      const gap = detail.values.find((v) => v.isGap)!;
      expect(gap).toMatchObject({ field: "total_amount", value: null, gapReason: "Not found in the document", state: "pending", effectiveValue: null });
      const inv = detail.values[0];
      expect(TEXT.slice(inv.evidenceStart!, inv.evidenceEnd!)).toBe(inv.evidence);
      expect(inv.fieldType).toBe("string");
      expect(detail.values.find((v) => v.field === "issue_date")!.fieldType).toBe("date");
      expect(detail.versions).toHaveLength(1);
    });

    it.each([
      [{ status: "queued" as const }, "queued"],
      [{ status: "extracting" as const }, "extracting"],
      [{ status: "failed" as const }, "failed"],
      [{ uploadStatus: "awaiting_upload" as const, status: "queued" as const }, "awaiting_upload"],
      [{ uploadStatus: "rejected" as const, status: "queued" as const }, "rejected"],
    ])("reports status %j as %s, with no values and the failure reason", async (opts, expected) => {
      const { docId } = await seed(opts);
      const detail = documentDetailSchema.parse((await (await as("read_only")).get(`/documents/${docId}`).expect(200)).body);
      expect(detail.currentVersion!.status).toBe(expected);
      expect(detail.values).toEqual([]);
      if (expected === "failed") expect(detail.currentVersion!.error).toBe("LLM exploded");
    });

    it("404s for unknown documents, versions and progress", async () => {
      const a = await as("read_only");
      await a.get("/documents/nope").expect(404);
      await a.get("/documents/nope/versions").expect(404);
      await a.get("/documents/nope/progress").expect(404);
      await a.get("/versions/00000000-0000-0000-0000-000000000000").expect(404);
      await a.get("/versions/00000000-0000-0000-0000-000000000000/text").expect(404);
      await a.get("/versions/not-a-uuid").expect(400);
    });

    it("serves the parsed text of a version", async () => {
      const { versionId } = await seed();
      const t = versionTextSchema.parse((await (await as("read_only")).get(`/versions/${versionId}/text`).expect(200)).body);
      expect(t.text).toBe(TEXT);
    });
  });

  describe("reviewing", () => {
    it("approve: records the review, keeps the value, updates progress, audits", async () => {
      const { versionId } = await seed();
      const res = await review("reviewer", versionId, "invoice_number", { action: "approve" }).then((r) => r.body);
      const parsed = reviewResponseSchema.parse(res);
      expect(parsed.value).toMatchObject({ state: "approved", effectiveValue: "INV-1", value: "INV-1" });
      expect(parsed.value.review).toMatchObject({ action: "approved", reviewerEmail: "reviewer@test.com", correctedValue: null });
      expect(parsed.progress).toMatchObject({ total: 5, approved: 1, pending: 4 });
      expect(parsed.versionIsLive).toBe(false);
      await new Promise((r) => setTimeout(r, 100));
      expect(await prisma.auditLog.count({ where: { action: "review.approved", entityId: parsed.value.id } })).toBe(1);
    });

    it("correct: stores the correction beside the value, which is never overwritten", async () => {
      const { versionId } = await seed();
      const res = await review("reviewer", versionId, "vendor_name", { action: "correct", value: "VENDOR INC", note: "typo in OCR" });
      expect(res.status).toBe(200);
      const parsed = reviewResponseSchema.parse(res.body);
      expect(parsed.value).toMatchObject({ state: "corrected", effectiveValue: "VENDOR INC", value: "VENDOR LLC" });
      expect(parsed.value.review).toMatchObject({ action: "corrected", correctedValue: "VENDOR INC", note: "typo in OCR" });
      expect((await prisma.extractedValue.findFirstOrThrow({ where: { versionId, field: "vendor_name" } })).value).toBe("VENDOR LLC");
      expect(parsed.progress).toMatchObject({ corrected: 1, approved: 0, pending: 4 });
    });

    it("a later review replaces the earlier one in the state, while the history keeps both (newest first)", async () => {
      const { versionId } = await seed();
      await review("reviewer", versionId, "vendor_name", { action: "correct", value: "A INC" });
      const res = reviewResponseSchema.parse((await review("second@test.com", versionId, "vendor_name", { action: "approve" })).body);
      expect(res.value.state).toBe("approved");
      expect(res.value.effectiveValue).toBe("VENDOR LLC");
      expect(res.value.reviewHistory.map((r) => [r.action, r.reviewerEmail])).toEqual([["approved", "second@test.com"], ["corrected", "reviewer@test.com"]]);
      expect(res.progress).toMatchObject({ approved: 1, corrected: 0 });
    });

    it("the same reviewer repeating the same decision does not add a row; another reviewer does", async () => {
      const { versionId } = await seed();
      await review("reviewer", versionId, "invoice_number", { action: "approve" });
      await review("reviewer", versionId, "invoice_number", { action: "approve" });
      expect(await prisma.review.count()).toBe(1);
      await review("second@test.com", versionId, "invoice_number", { action: "approve" });
      expect(await prisma.review.count()).toBe(2);
    });

    it("gaps can be reviewed: approving confirms the value is absent, correcting fills it in", async () => {
      const { versionId } = await seed();
      const approved = reviewResponseSchema.parse((await review("reviewer", versionId, "total_amount", { action: "approve" })).body);
      expect(approved.value).toMatchObject({ isGap: true, state: "approved", effectiveValue: null });
      const filled = reviewResponseSchema.parse((await review("reviewer", versionId, "total_amount", { action: "correct", value: "5230.29" })).body);
      expect(filled.value).toMatchObject({ isGap: true, value: null, state: "corrected", effectiveValue: "5230.29" });
    });

    it.each([
      ["a wrong date format", "issue_date", { action: "correct", value: "14/09/2025" }, /ISO date/],
      ["a non-numeric money value", "total_amount", { action: "correct", value: "$5,230.29" }, /plain money/],
      ["a correction equal to the extracted value", "invoice_number", { action: "correct", value: "INV-1" }, /approve it instead/],
    ])("rejects %s with 400 and records nothing", async (_n, field, body, message) => {
      const { versionId } = await seed();
      const res = await review("reviewer", versionId, field, body);
      expect(res.status).toBe(400);
      expect(JSON.stringify(res.body)).toMatch(message);
      expect(await prisma.review.count()).toBe(0);
    });

    it.each([
      ["no action", {}],
      ["an unknown action", { action: "delete" }],
      ["a correction without a value", { action: "correct" }],
      ["a blank correction", { action: "correct", value: "   " }],
      ["an over-long note", { action: "correct", value: "X", note: "n".repeat(1001) }],
    ])("rejects %s with 400", async (_n, body) => {
      const { versionId } = await seed();
      expect((await review("reviewer", versionId, "vendor_name", body)).status).toBe(400);
      expect(await prisma.review.count()).toBe(0);
    });

    it("404s for an unknown value and 400s for a malformed id", async () => {
      const a = await as("reviewer");
      await a.post("/values/00000000-0000-0000-0000-000000000000/review").send({ action: "approve" }).expect(404);
      await a.post("/values/nope/review").send({ action: "approve" }).expect(400);
    });

    it("409s for a value of a version that is not extracted (and cannot even exist for failed ones)", async () => {
      const { versionId } = await seed();
      await prisma.documentVersion.update({ where: { id: versionId }, data: { status: "extracting" } });
      const res = await review("reviewer", versionId, "invoice_number", { action: "approve" });
      expect(res.status).toBe(409);
      expect(res.body.message).toMatch(/after extraction/);
    });

    it("409s for a value of an older version: only the latest version can be reviewed, older ones stay readable", async () => {
      const v1 = await seed({ docId: "doc-two", versionNo: 1 });
      await review("reviewer", v1.versionId, "invoice_number", { action: "approve" });
      const v2 = await seed({ docId: "doc-two", versionNo: 2 });
      const res = await review("reviewer", v1.versionId, "vendor_name", { action: "approve" });
      expect(res.status).toBe(409);
      expect(res.body.message).toMatch(/latest version/);
      await review("reviewer", v2.versionId, "vendor_name", { action: "approve" }).then((r) => expect(r.status).toBe(200));

      const old = versionDetailSchema.parse((await (await as("read_only")).get(`/versions/${v1.versionId}`).expect(200)).body);
      expect(old.version).toMatchObject({ versionNo: 1, isLatest: false });
      expect(old.values.find((v) => v.field === "invoice_number")!.state).toBe("approved"); // its review is still there
    });
  });

  describe("going live", () => {
    it("a version goes live exactly when its last value is reviewed", async () => {
      const { docId, versionId } = await seed();
      const results = await approveAll(versionId);
      expect(results.map((r) => r.body.versionIsLive)).toEqual([false, false, false, false, true]);
      expect((await prisma.document.findUniqueOrThrow({ where: { id: docId } })).liveVersionId).toBe(versionId);
      const detail = documentDetailSchema.parse((await (await as("read_only")).get(`/documents/${docId}`).expect(200)).body);
      expect(detail).toMatchObject({ liveVersionNo: 1 });
      expect(detail.currentVersion).toMatchObject({ isLive: true, progress: { total: 5, pending: 0, approved: 5 } });
    });

    it("a version with unreviewed gaps never goes live", async () => {
      const { docId, versionId } = await seed();
      for (const [field] of FIELDS.slice(0, 4)) await review("reviewer", versionId, field, { action: "approve" });
      expect((await prisma.document.findUniqueOrThrow({ where: { id: docId } })).liveVersionId).toBeNull();
    });

    it("the last two reviews arriving at the same moment still make the version live", async () => {
      const { docId, versionId } = await seed();
      for (const [field] of FIELDS.slice(0, 3)) await review("reviewer", versionId, field, { action: "approve" });
      const a = await as("reviewer");
      const b = await as("second@test.com");
      await Promise.all([a.post(`/values/${await valueId(versionId, "vendor_name")}/review`).send({ action: "approve" }), b.post(`/values/${await valueId(versionId, "total_amount")}/review`).send({ action: "approve" })]);
      expect((await prisma.document.findUniqueOrThrow({ where: { id: docId } })).liveVersionId).toBe(versionId);
    });

    it("version 2 stays pending while version 1 remains live, and replaces it once fully reviewed", async () => {
      const v1 = await seed({ docId: "doc-live", versionNo: 1 });
      await approveAll(v1.versionId);
      const v2 = await seed({ docId: "doc-live", versionNo: 2 });
      const mid = documentDetailSchema.parse((await (await as("read_only")).get("/documents/doc-live").expect(200)).body);
      expect(mid).toMatchObject({ liveVersionNo: 1 });
      expect(mid.currentVersion).toMatchObject({ versionNo: 2, isLive: false, isLatest: true });
      expect(mid.versions.map((v) => [v.versionNo, v.isLive, v.isLatest])).toEqual([[2, false, true], [1, true, false]]);

      await approveAll(v2.versionId);
      const end = documentDetailSchema.parse((await (await as("read_only")).get("/documents/doc-live").expect(200)).body);
      expect(end.liveVersionNo).toBe(2);
      expect(end.versions.map((v) => [v.versionNo, v.isLive])).toEqual([[2, true], [1, false]]);
    });

    it("re-reviewing after going live does not unset it", async () => {
      const { docId, versionId } = await seed();
      await approveAll(versionId);
      const again = await review("second@test.com", versionId, "invoice_number", { action: "correct", value: "INV-2" });
      expect(again.body.versionIsLive).toBe(true);
      expect((await prisma.document.findUniqueOrThrow({ where: { id: docId } })).liveVersionId).toBe(versionId);
    });
  });

  describe("versions: what changed and what was carried over", () => {
    /** v1 fully reviewed (one correction), then v2 shaped as the worker leaves it: 3 values carried, 2 changed. */
    async function twoVersions() {
      const v1 = await seed({ docId: "doc-cmp", versionNo: 1 });
      await review("reviewer", v1.versionId, "invoice_number", { action: "approve" });
      await review("reviewer", v1.versionId, "issue_date", { action: "approve" });
      await review("reviewer", v1.versionId, "due_date", { action: "correct", value: "2025-10-20", note: "per email" });
      await review("reviewer", v1.versionId, "vendor_name", { action: "approve" });
      await review("reviewer", v1.versionId, "total_amount", { action: "approve" }); // confirms the gap
      const v2 = await seed({ docId: "doc-cmp", versionNo: 2 });
      const reviewer = await prisma.user.findUniqueOrThrow({ where: { email: "reviewer@test.com" } });
      for (const field of ["invoice_number", "issue_date", "vendor_name"]) {
        const prev = await prisma.extractedValue.findFirstOrThrow({ where: { versionId: v1.versionId, field }, include: { reviews: true } });
        const cur = await prisma.extractedValue.findFirstOrThrow({ where: { versionId: v2.versionId, field } });
        await prisma.extractedValue.update({ where: { id: cur.id }, data: { prevValueId: prev.id } });
        await prisma.review.create({ data: { versionId: v2.versionId, valueId: cur.id, reviewerId: reviewer.id, action: "carried_over", carriedFromReviewId: prev.reviews[0].id } });
      }
      for (const field of ["due_date", "total_amount"]) {
        const prev = await prisma.extractedValue.findFirstOrThrow({ where: { versionId: v1.versionId, field } });
        const cur = await prisma.extractedValue.findFirstOrThrow({ where: { versionId: v2.versionId, field } });
        await prisma.extractedValue.update({ where: { id: cur.id }, data: field === "due_date" ? { prevValueId: prev.id, value: "2025-11-13", evidenceHash: "changed" } : { prevValueId: prev.id } });
      }
      return { v1, v2 };
    }

    it("shows carried-over values as such, and changed values with the previous value and how it was reviewed", async () => {
      await twoVersions();
      const d = documentDetailSchema.parse((await (await as("read_only")).get("/documents/doc-cmp").expect(200)).body);
      const f = Object.fromEntries(d.values.map((v) => [v.field, v]));
      expect(f.invoice_number).toMatchObject({ state: "carried_over", effectiveValue: "INV-1", previous: { versionNo: 1, state: "approved", changed: false, reviewerEmail: "reviewer@test.com" } });
      expect(f.due_date).toMatchObject({ state: "pending", value: "2025-11-13", previous: { versionNo: 1, value: "2025-10-14", effectiveValue: "2025-10-20", state: "corrected", changed: true } });
      expect(f.total_amount.state).toBe("pending");
      expect(f.total_amount.previous).toMatchObject({ state: "approved", changed: false }); // a confirmed gap, but gaps are never carried
    });

    it("counts carried-over values as reviewed in the progress", async () => {
      await twoVersions();
      const p = progressSchema.parse((await (await as("read_only")).get("/documents/doc-cmp/progress").expect(200)).body);
      expect(p).toMatchObject({ versionNo: 2, total: 5, carriedOver: 3, pending: 2, approved: 0, corrected: 0 });
    });

    it("the reviewer finishes the version by reviewing only the two pending values, and it goes live", async () => {
      const { v2 } = await twoVersions();
      expect((await review("reviewer", v2.versionId, "due_date", { action: "approve" })).body.versionIsLive).toBe(false);
      const last = reviewResponseSchema.parse((await review("reviewer", v2.versionId, "total_amount", { action: "approve" })).body);
      expect(last.versionIsLive).toBe(true);
      expect(last.progress).toMatchObject({ pending: 0, carriedOver: 3, approved: 2 });
      expect(documentDetailSchema.parse((await (await as("read_only")).get("/documents/doc-cmp").expect(200)).body).liveVersionNo).toBe(2);
    });

    it("a carried-over value can still be corrected, which replaces the carried review", async () => {
      const { v2 } = await twoVersions();
      const res = reviewResponseSchema.parse((await review("reviewer", v2.versionId, "invoice_number", { action: "correct", value: "INV-9" })).body);
      expect(res.value).toMatchObject({ state: "corrected", effectiveValue: "INV-9" });
      expect(res.value.reviewHistory.map((r) => r.action)).toEqual(["corrected", "carried_over"]);
      expect(res.progress.carriedOver).toBe(2);
    });
  });

  describe("progress", () => {
    it("counts pending / approved / corrected for the current version, or a chosen version", async () => {
      const v1 = await seed({ docId: "doc-p", versionNo: 1 });
      await review("reviewer", v1.versionId, "invoice_number", { action: "approve" });
      const v2 = await seed({ docId: "doc-p", versionNo: 2 });
      await review("reviewer", v2.versionId, "vendor_name", { action: "correct", value: "X" });
      await review("reviewer", v2.versionId, "issue_date", { action: "approve" });
      const a = await as("read_only");
      expect(progressSchema.parse((await a.get("/documents/doc-p/progress").expect(200)).body)).toEqual({ versionId: v2.versionId, versionNo: 2, total: 5, pending: 3, approved: 1, corrected: 1, carriedOver: 0 });
      expect(progressSchema.parse((await a.get("/documents/doc-p/progress?version=1").expect(200)).body)).toMatchObject({ versionNo: 1, approved: 1, pending: 4 });
      await a.get("/documents/doc-p/progress?version=9").expect(404);
      await a.get("/documents/doc-p/progress?version=abc").expect(400);
    });

    it("counts only the newest review per value", async () => {
      const { docId, versionId } = await seed();
      await review("reviewer", versionId, "vendor_name", { action: "correct", value: "A" });
      await review("reviewer", versionId, "vendor_name", { action: "approve" });
      expect(progressSchema.parse((await (await as("read_only")).get(`/documents/${docId}/progress`).expect(200)).body)).toMatchObject({ approved: 1, corrected: 0, pending: 4 });
    });

    it("is all zeros for a version that has no values yet", async () => {
      const { docId } = await seed({ status: "queued" });
      expect(progressSchema.parse((await (await as("read_only")).get(`/documents/${docId}/progress`).expect(200)).body)).toMatchObject({ total: 0, pending: 0 });
    });

    it("lists the versions of a document newest first", async () => {
      await seed({ docId: "doc-h", versionNo: 1 });
      await seed({ docId: "doc-h", versionNo: 2 });
      const v = (await (await as("read_only")).get("/documents/doc-h/versions").expect(200)).body.map((x: unknown) => versionSummarySchema.parse(x));
      expect(v.map((x: { versionNo: number }) => x.versionNo)).toEqual([2, 1]);
    });
  });
});

describe.skipIf(!url)("GET /health (integration)", () => {
  it("is public and reports ok while the database is reachable", async () => {
    const ref = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const app = ref.createNestApplication();
    configureApp(app);
    await app.init();
    try {
      const res = await request(app.getHttpServer()).get("/health").expect(200);
      expect(res.body).toEqual({ status: "ok" });
    } finally {
      await app.close();
    }
  });
});
