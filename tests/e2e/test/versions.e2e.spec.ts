import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Harness } from "../src/harness";

const url = process.env.TEST_DATABASE_URL;

interface Detail {
  liveVersionNo: number | null;
  currentVersion: { versionNo: number; status: string; progress: { pending: number; carriedOver: number; approved: number; corrected: number } };
  values: Array<{ id: string; field: string; value: string | null; state: string; effectiveValue: string | null; previous: { versionNo: number; changed: boolean; state: string; effectiveValue: string | null } | null }>;
}

describe.skipIf(!url)("versions and carry-over (real API + worker processes, mock LLM)", () => {
  let h: Harness;

  beforeAll(async () => {
    h = await Harness.create();
    await h.reset();
    await h.startApi();
  });
  beforeEach(async () => {
    await h.worker.kill("SIGKILL");
    await h.reset();
    await h.login("reviewer@e2e.test");
    await h.startWorker();
  });
  afterAll(async () => {
    await h?.close();
  });

  // The invoice uploads need a creator; reviews need a reviewer. Both are seeded by the harness.
  const asCreator = () => h.login("creator@e2e.test");
  const asReviewer = () => h.login("reviewer@e2e.test");
  const detail = (docId: string) => h.getJson<Detail>(`/documents/${docId}`);

  it("the revised invoice leaves exactly the two changed values for review; the other three keep their review", async () => {
    await asCreator();
    const v1 = await h.upload("invoice", "invoice-001.pdf");
    await h.waitForStatus(v1.versionId, "extracted");

    await asReviewer();
    const first = await detail(v1.documentId);
    for (const v of first.values) {
      // a reviewer approves everything but corrects the total
      const body = v.field === "total_amount" ? { action: "correct", value: "5230.30", note: "rounding" } : { action: "approve" };
      expect((await h.review(v.id, body)).status).toBe(200);
    }
    expect((await detail(v1.documentId)).liveVersionNo).toBe(1);

    await asCreator();
    const v2 = await h.upload("invoice", "invoice-001.v2.pdf", v1.documentId);
    await h.waitForStatus(v2.versionId, "extracted");

    await asReviewer();
    const d = await detail(v1.documentId);
    expect(d.currentVersion).toMatchObject({ versionNo: 2, status: "extracted", progress: { pending: 2, carriedOver: 3 } });
    const byField = Object.fromEntries(d.values.map((v) => [v.field, v]));
    expect(d.values.filter((v) => v.state === "pending").map((v) => v.field).sort()).toEqual(["due_date", "total_amount"]);
    expect(["invoice_number", "issue_date", "vendor_name"].map((f) => byField[f].state)).toEqual(["carried_over", "carried_over", "carried_over"]);

    // changed values show what they were and how they were reviewed
    expect(byField.due_date.previous).toMatchObject({ versionNo: 1, changed: true, state: "approved", effectiveValue: "2025-10-14" });
    expect(byField.due_date.value).toBe("2025-11-13");
    expect(byField.total_amount.previous).toMatchObject({ changed: true, state: "corrected", effectiveValue: "5230.30" });
    expect(byField.total_amount.value).toBe("6126.45");

    expect(d.liveVersionNo).toBe(1); // v2 is not live until its two changed values are reviewed
    expect((await h.review(byField.due_date.id, { action: "approve" })).json.versionIsLive).toBe(false);
    expect((await h.review(byField.total_amount.id, { action: "approve" })).json.versionIsLive).toBe(true);
    expect((await detail(v1.documentId)).liveVersionNo).toBe(2);

    // version 1 and its reviews are still there, unchanged
    const old = await h.getJson<{ values: Array<{ field: string; state: string; effectiveValue: string | null }> }>(`/versions/${v1.versionId}`);
    expect(old.values.find((v) => v.field === "total_amount")).toMatchObject({ state: "corrected", effectiveValue: "5230.30" });
    expect(await h.prisma.extractedValue.count({ where: { versionId: v1.versionId } })).toBe(5);
  });

  it("uploading a new version while the previous one is still being extracted queues it and keeps the order", async () => {
    h.mock.delayMs = 2000;
    await asCreator();
    const v1 = await h.upload("invoice", "invoice-001.pdf");
    const v2 = await h.upload("invoice", "invoice-001.v2.pdf", v1.documentId);
    await h.waitForStatus(v1.versionId, "extracting");
    expect(await h.status(v2.versionId)).toBe("queued");
    await h.waitForStatus(v2.versionId, "extracted", 60_000);
    await asReviewer();
    // v1 was never reviewed, so there was nothing to carry: everything in v2 is pending, each linked to v1
    const d = await detail(v1.documentId);
    expect(d.values.every((v) => v.state === "pending" && v.previous?.versionNo === 1)).toBe(true);
    expect(d.values.filter((v) => v.previous?.changed).map((v) => v.field).sort()).toEqual(["due_date", "total_amount"]);
  });

  it("a version whose text differs only in layout is copied without calling the model, and still needs review", async () => {
    await asCreator();
    const v1 = await h.upload("invoice", "invoice-001.pdf");
    await h.waitForStatus(v1.versionId, "extracted");
    await asReviewer();
    for (const v of (await detail(v1.documentId)).values) await h.review(v.id, { action: "approve" });
    const callsBefore = h.mock.requests.length;

    await asCreator();
    // the same PDF bytes are, trivially, identical text
    const v2 = await h.upload("invoice", "invoice-001.pdf", v1.documentId);
    await h.waitForStatus(v2.versionId, "extracted");
    expect(h.mock.requests.length).toBe(callsBefore); // no second LLM call

    await asReviewer();
    const d = await detail(v1.documentId);
    expect(d.currentVersion).toMatchObject({ versionNo: 2, progress: { pending: 5, carriedOver: 0 } });
    expect(d.values.every((v) => v.state === "pending" && v.previous?.changed === false)).toBe(true);
    expect(d.liveVersionNo).toBe(1);
  });
});
