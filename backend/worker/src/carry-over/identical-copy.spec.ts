import { describe, expect, it } from "vitest";
import { normalizeText, sha256Hex } from "../text/normalize";
import { copyValuesForIdenticalText } from "./identical-copy";
import type { PreviousValue } from "./carry-over-planner";

const prev = (field: string, value: string | null, evidence: string | null): PreviousValue => ({
  id: `p-${field}`, field, value, evidence, evidenceHash: evidence ? sha256Hex(normalizeText(evidence)) : null, isGap: value === null, gapReason: value === null ? "not stated" : null, latestReview: null,
});

describe("copyValuesForIdenticalText", () => {
  it("copies values and evidence and recomputes offsets in the new layout", () => {
    // same words, moved down the page and re-wrapped
    const text = "HEADER\n\n\nDue Date:\n2025-10-14\nTotal Due: $5,230.29";
    const out = copyValuesForIdenticalText([prev("due_date", "2025-10-14", "Due Date: 2025-10-14"), prev("total", "5230.29", "Total Due: $5,230.29")], text);
    expect(out[0]).toMatchObject({ field: "due_date", value: "2025-10-14", isGap: false, evidence: "Due Date:\n2025-10-14" });
    expect(text.slice(out[0].evidenceStart!, out[0].evidenceEnd!)).toBe("Due Date:\n2025-10-14");
    expect(out[1].evidence).toBe("Total Due: $5,230.29");
    expect(text.slice(out[1].evidenceStart!, out[1].evidenceEnd!)).toBe(out[1].evidence);
  });
  it("keeps the evidence hash so later versions still compare equal", () => {
    const p = prev("a", "1", "Fee: $1");
    expect(copyValuesForIdenticalText([p], "x Fee: $1 y")[0].evidenceHash).toBe(p.evidenceHash);
  });
  it("copies gaps with their reason", () => {
    expect(copyValuesForIdenticalText([prev("income", null, null)], "text")[0]).toMatchObject({ isGap: true, value: null, evidence: null, gapReason: "not stated" });
  });
  it("never throws if the evidence cannot be located again; it keeps the old quote without offsets", () => {
    const out = copyValuesForIdenticalText([prev("a", "1", "gone")], "something else")[0];
    expect(out).toMatchObject({ value: "1", evidence: "gone", evidenceStart: null, evidenceEnd: null });
  });
});
