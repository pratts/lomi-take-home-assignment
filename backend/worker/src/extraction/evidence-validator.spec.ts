import { describe, expect, it } from "vitest";
import { DOCUMENT_FIELDS } from "@app/contracts";
import type { LlmItem } from "../llm/extraction-schema";
import { EvidenceValidator } from "./evidence-validator";

const TEXT = "Invoice Number: INV-2025-0847\nIssue Date: 2025-09-14\nDue Date: 2025-10-14\nVENDOR LLC\nTotal Due: $5,230.29\nTerm: twenty-four (24)\nmonths, commencing";
const v = new EvidenceValidator();
const fields = DOCUMENT_FIELDS.invoice;
const item = (field: string, value: string | null, evidence: string | null, reason: string | null = null): LlmItem => ({ field, value, evidence, reason });
const run = (items: LlmItem[], spec = fields) => v.validate(spec, items, TEXT);
const one = (i: LlmItem, field = i.field) => run([i], fields.filter((f) => f.field === field))[0];

describe("EvidenceValidator", () => {
  it("keeps a value whose evidence appears verbatim, with original passage and offsets", () => {
    const r = one(item("invoice_number", "INV-2025-0847", "Invoice Number: INV-2025-0847"));
    expect(r).toMatchObject({ isGap: false, value: "INV-2025-0847", evidence: "Invoice Number: INV-2025-0847", gapReason: null });
    expect(TEXT.slice(r.evidenceStart!, r.evidenceEnd!)).toBe(r.evidence);
    expect(r.evidenceHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("stores a gap (value null) when the evidence is not in the document - the hallucination defence", () => {
    const r = one(item("invoice_number", "INV-9999", "Invoice Number: INV-9999"));
    expect(r).toMatchObject({ isGap: true, value: null, evidence: null, evidenceHash: null });
    expect(r.gapReason).toMatch(/not found verbatim/);
  });

  it("tolerates a swapped sentence mark at the end of the quote and stores the document's own wording", () => {
    const r = one(item("invoice_number", "INV-2025-0847", "Invoice Number: INV-2025-0847."));
    expect(r).toMatchObject({ isGap: false, evidence: "Invoice Number: INV-2025-0847" });
  });

  it("rejects evidence that is only a paraphrase", () => {
    expect(one(item("vendor_name", "Vendor", "the vendor is VENDOR LLC")).isGap).toBe(true);
  });

  it("accepts evidence that differs only in whitespace or line breaks", () => {
    const r = one(item("issue_date", "2025-09-14", "Issue   Date:\n2025-09-14"));
    expect(r.isGap).toBe(false);
    expect(r.evidence).toBe("Issue Date: 2025-09-14");
  });

  it("turns a null value into a gap carrying the model's reason", () => {
    const r = one(item("due_date", null, null, "No due date appears"));
    expect(r).toMatchObject({ isGap: true, value: null, gapReason: "No due date appears" });
  });

  it("gives a default reason when the model gives none", () => {
    expect(one(item("due_date", null, null)).gapReason).toBe("Not found in the document");
    expect(one(item("due_date", "  ", null)).gapReason).toBe("Not found in the document");
  });

  it("gaps a value that has no quoted evidence", () => {
    expect(one(item("vendor_name", "VENDOR LLC", null)).gapReason).toMatch(/No supporting evidence/);
    expect(one(item("vendor_name", "VENDOR LLC", "  ")).isGap).toBe(true);
  });

  it("creates a gap for a field the model omitted, and ignores fields nobody asked for", () => {
    const out = run([item("invoice_number", "INV-2025-0847", "Invoice Number: INV-2025-0847"), item("surprise", "x", "Total")]);
    expect(out).toHaveLength(fields.length);
    expect(out.map((o) => o.field)).toEqual(fields.map((f) => f.field));
    expect(out.find((o) => o.field === "total_amount")).toMatchObject({ isGap: true, gapReason: "Model returned no entry for this field" });
  });

  it("uses the first entry when the model repeats a field", () => {
    const r = one(item("invoice_number", "INV-2025-0847", "Invoice Number: INV-2025-0847"));
    const out = run([item("invoice_number", "INV-2025-0847", "Invoice Number: INV-2025-0847"), item("invoice_number", "WRONG", "WRONG")]);
    expect(out.find((o) => o.field === "invoice_number")!.value).toBe(r.value);
  });

  describe("type checks", () => {
    it.each([
      ["2025-9-14", false], ["14/09/2025", false], ["2025-13-40", false], ["2025-02-30", false], ["2025-09-14", true],
    ])("date %s -> ok=%s", (value, ok) => {
      const r = one(item("issue_date", value, "Issue Date: 2025-09-14"));
      expect(!r.isGap).toBe(ok);
    });

    it("money must be a plain number and must appear in the evidence", () => {
      expect(one(item("total_amount", "5230.29", "Total Due: $5,230.29")).isGap).toBe(false);
      expect(one(item("total_amount", "$5,230.29", "Total Due: $5,230.29")).gapReason).toMatch(/plain money/);
      expect(one(item("total_amount", "6126.45", "Total Due: $5,230.29")).gapReason).toMatch(/not supported by the quoted evidence/);
    });

    it("accepts a whole-dollar value reported with .00", () => {
      const spec = [{ field: "x", type: "money" as const }];
      const r = v.validate(spec, [item("x", "1985.00", "rent reached $1,985 per month")], "rent reached $1,985 per month");
      expect(r[0].isGap).toBe(false);
    });

    it("number/percent values are checked against the evidence digits", () => {
      const spec = [{ field: "t", type: "number" as const }, { field: "p", type: "percent" as const }];
      const text = "term twenty-four (24) months; vacancy rate declined to 4.2%, down";
      const out = v.validate(spec, [item("t", "24", "twenty-four (24) months"), item("p", "4.2", "declined to 4.2%")], text);
      expect(out.map((o) => o.isGap)).toEqual([false, false]);
      const bad = v.validate(spec, [item("t", "36", "twenty-four (24) months"), item("p", "5.9", "declined to 4.2%")], text);
      expect(bad.map((o) => o.isGap)).toEqual([true, true]);
    });
  });
});
