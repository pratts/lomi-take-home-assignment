import { describe, expect, it } from "vitest";
import type { Review } from "@app/db";
import { fieldOrder, fieldTypeOf, newestFirst, toValueView, type ValueWithReviews } from "./views";

const t = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s));
const review = (id: string, s: number, over: Partial<Review> = {}) => ({
  id, versionId: "v", valueId: "val", reviewerId: "u", action: "approved" as const, correctedValue: null, note: null, carriedFromReviewId: null, createdAt: t(s), reviewer: { email: "r@x.com" }, ...over,
});
const value = (reviews: ValueWithReviews["reviews"], over: Partial<ValueWithReviews> = {}): ValueWithReviews => ({
  id: "val", versionId: "v", field: "total_amount", value: "100.00", evidence: "Total: $100.00", evidenceHash: "h", evidenceStart: 0, evidenceEnd: 14, isGap: false, gapReason: null, prevValueId: null, createdAt: t(0), reviews, ...over,
});

describe("toValueView", () => {
  it("is pending with no review, effective value = extracted", () => {
    const v = toValueView(value([]), "invoice");
    expect(v).toMatchObject({ state: "pending", effectiveValue: "100.00", review: null, reviewHistory: [], fieldType: "money" });
  });
  it("the newest review wins; a correction becomes the effective value", () => {
    const v = toValueView(value([review("a", 1), review("b", 2, { action: "corrected", correctedValue: "120.00", note: "typo" })]), "invoice");
    expect(v.state).toBe("corrected");
    expect(v.effectiveValue).toBe("120.00");
    expect(v.value).toBe("100.00"); // the extracted value is never replaced
    expect(v.reviewHistory.map((r) => r.id)).toEqual(["b", "a"]);
    expect(v.review).toMatchObject({ id: "b", note: "typo", reviewerEmail: "r@x.com" });
  });
  it("a later approval after a correction restores the extracted value as effective", () => {
    const v = toValueView(value([review("a", 1, { action: "corrected", correctedValue: "9" }), review("b", 2)]), "invoice");
    expect(v).toMatchObject({ state: "approved", effectiveValue: "100.00" });
  });
  it("carried-over reviews keep a carried correction", () => {
    const v = toValueView(value([review("a", 1, { action: "carried_over", correctedValue: "55.00" })]), "invoice");
    expect(v).toMatchObject({ state: "carried_over", effectiveValue: "55.00" });
  });
  it("breaks a createdAt tie by id so the order is deterministic", () => {
    expect(newestFirst([review("a", 1), review("b", 1)]).map((r) => r.id)).toEqual(["b", "a"]);
  });
  it("a gap has no value and keeps its reason", () => {
    const v = toValueView(value([], { value: null, evidence: null, isGap: true, gapReason: "Not in the document" }), "invoice");
    expect(v).toMatchObject({ isGap: true, value: null, effectiveValue: null, gapReason: "Not in the document", state: "pending" });
  });
});

describe("toValueView: previous version", () => {
  const prevRow = (over: Partial<ValueWithReviews> = {}, reviews: ValueWithReviews["reviews"] = []) => ({
    ...value([]), id: "pv", versionId: "pver", reviews, version: { versionNo: 1 }, ...over,
  });
  it("is null when there is no previous version", () => expect(toValueView(value([]), "invoice").previous).toBeNull());
  it("shows the previous value and its review, flagged unchanged when value and evidence match", () => {
    const v = toValueView(value([], { prevValue: prevRow({}, [review("p1", 1, { action: "corrected", correctedValue: "99.00" })]) }), "invoice");
    expect(v.previous).toEqual({ versionNo: 1, value: "100.00", effectiveValue: "99.00", state: "corrected", reviewerEmail: "r@x.com", changed: false });
  });
  it("flags a changed value", () => {
    const v = toValueView(value([], { value: "120.00", prevValue: prevRow() }), "invoice");
    expect(v.previous).toMatchObject({ changed: true, value: "100.00", state: "pending", effectiveValue: "100.00" });
  });
  it("flags changed evidence even when the value is the same", () => {
    const v = toValueView(value([], { evidenceHash: "new", prevValue: prevRow() }), "invoice");
    expect(v.previous!.changed).toBe(true);
  });
});

describe("field helpers", () => {
  it("looks up field types per document type and defaults to string", () => {
    expect(fieldTypeOf("invoice", "issue_date")).toBe("date");
    expect(fieldTypeOf("lease", "term_months")).toBe("number");
    expect(fieldTypeOf("invoice", "unknown")).toBe("string");
    expect(fieldTypeOf("poem", "x")).toBe("string");
  });
  it("orders fields as the document type defines them, unknown ones last", () => {
    const order = fieldOrder("invoice");
    expect(["total_amount", "invoice_number", "zzz", "vendor_name"].sort((a, b) => order(a) - order(b))).toEqual(["invoice_number", "vendor_name", "total_amount", "zzz"]);
  });
});
