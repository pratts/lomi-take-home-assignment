import { describe, expect, it } from "vitest";
import { findEvidenceSpan, normalizeText, normalizeWithMap } from "./normalize";

describe("normalizeText", () => {
  it("collapses whitespace, newlines and non-breaking spaces", () => {
    expect(normalizeText("  Harborview\n  Residential LP \n")).toBe("Harborview Residential LP");
  });
  it("folds ligatures, full-width digits and typographic quotes/dashes", () => {
    expect(normalizeText("oﬃce １２ “quoted” ’s – x")).toBe('office 12 "quoted" \'s - x');
  });
  it("drops soft hyphens and zero-width characters", () => {
    expect(normalizeText("in­voice​ 12")).toBe("invoice 12");
  });
  it("preserves case", () => {
    expect(normalizeText("Total DUE")).toBe("Total DUE");
  });
  it("handles empty and whitespace-only input", () => {
    expect(normalizeText("")).toBe("");
    expect(normalizeText(" \n\t ")).toBe("");
  });
  it("keeps one map entry per normalized character", () => {
    const n = normalizeWithMap("a \n bﬁ");
    expect(n.text).toBe("a bfi");
    expect(n.starts).toHaveLength(n.text.length);
    expect(n.ends).toHaveLength(n.text.length);
  });
});

describe("findEvidenceSpan", () => {
  const doc = "Rent: $2,350.00,\ndue on the first\nday of each month. Rent: $9.";
  const norm = normalizeWithMap(doc);

  it("returns the exact original passage and offsets, even across line breaks", () => {
    const span = findEvidenceSpan(doc, norm, "due on the first day of each month")!;
    expect(span.text).toBe("due on the first\nday of each month");
    expect(doc.slice(span.start, span.end)).toBe(span.text);
  });
  it("matches a quote the model reformatted (extra spaces, curly quotes)", () => {
    expect(findEvidenceSpan(doc, norm, "  Rent:   $2,350.00,  ")!.text).toBe("Rent: $2,350.00");
  });
  it("returns the first occurrence", () => {
    expect(findEvidenceSpan(doc, norm, "Rent:")!.start).toBe(0);
  });
  it("maps a ligature in the source to its original characters", () => {
    const src = "The oﬃce is open";
    const span = findEvidenceSpan(src, normalizeWithMap(src), "office is open")!;
    expect(span.text).toBe("oﬃce is open");
  });
  it("is case-sensitive and rejects paraphrases", () => {
    expect(findEvidenceSpan(doc, norm, "rent: $2,350.00")).toBeNull();
    expect(findEvidenceSpan(doc, norm, "due on the 1st")).toBeNull();
  });
  it("ignores sentence punctuation the model added or swapped at the very edges of a quote", () => {
    const text = "the sum of $3,525.00 as a security deposit,\nto be held";
    const n = normalizeWithMap(text);
    expect(findEvidenceSpan(text, n, "the sum of $3,525.00 as a security deposit.")!.text).toBe("the sum of $3,525.00 as a security deposit");
    expect(findEvidenceSpan(text, n, "...the sum of $3,525.00 as a security deposit;")!.text).toBe("the sum of $3,525.00 as a security deposit");
  });
  it("does not relax anything inside the quote: a changed word or number is still a miss", () => {
    const text = "the sum of $3,525.00 as a security deposit, held";
    const n = normalizeWithMap(text);
    expect(findEvidenceSpan(text, n, "the sum of $3,525.01 as a security deposit.")).toBeNull();
    expect(findEvidenceSpan(text, n, "the sum of $3,525.00 as security deposit")).toBeNull();
  });
  it("a quote that is only punctuation is empty", () => {
    expect(findEvidenceSpan("a.b", normalizeWithMap("a.b"), " ., ")).toBeNull();
  });
  it("rejects an empty quote", () => {
    expect(findEvidenceSpan(doc, norm, "   ")).toBeNull();
  });
});
