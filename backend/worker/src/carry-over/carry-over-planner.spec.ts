import { describe, expect, it } from "vitest";
import { normalizeText, sha256Hex } from "../text/normalize";
import { CarryOverPlanner, type PreviousReview, type PreviousValue } from "./carry-over-planner";

const planner = new CarryOverPlanner();
const hash = (quote: string) => sha256Hex(normalizeText(quote));
const review = (over: Partial<PreviousReview> = {}): PreviousReview => ({ id: "rev-1", reviewerId: "user-1", action: "approved", correctedValue: null, note: null, ...over });
const prev = (field: string, value: string | null, quote: string | null, latestReview: PreviousReview | null, over: Partial<PreviousValue> = {}): PreviousValue => ({
  id: `prev-${field}`, field, value, evidence: quote, evidenceHash: quote ? hash(quote) : null, isGap: value === null, gapReason: value === null ? "not found" : null, latestReview, ...over,
});
const next = (field: string, value: string | null, quote: string | null) => ({ field, value, evidenceHash: quote ? hash(quote) : null, isGap: value === null });

describe("CarryOverPlanner", () => {
  it("keeps the review when value and evidence are unchanged, crediting the original reviewer", () => {
    const links = planner.plan([next("due_date", "2025-10-14", "Due Date: 2025-10-14")], [prev("due_date", "2025-10-14", "Due Date: 2025-10-14", review())]);
    expect(links.get("due_date")).toEqual({ prevValueId: "prev-due_date", carry: { reviewerId: "user-1", action: "carried_over", correctedValue: null, note: null, carriedFromReviewId: "rev-1" } });
  });

  it("carries a reviewer's correction (and note) along with the approval", () => {
    const r = review({ action: "corrected", correctedValue: "2400.00", note: "amended" });
    const link = planner.plan([next("rent", "2350.00", "monthly rent of $2,350.00")], [prev("rent", "2350.00", "monthly rent of $2,350.00", r)]).get("rent")!;
    expect(link.carry).toMatchObject({ correctedValue: "2400.00", note: "amended", carriedFromReviewId: "rev-1" });
  });

  it("carries a carried-over review again (a value unchanged across three versions)", () => {
    const r = review({ id: "rev-2", action: "carried_over" });
    expect(planner.plan([next("a", "x", "q")], [prev("a", "x", "q", r)]).get("a")!.carry).toMatchObject({ carriedFromReviewId: "rev-2" });
  });

  it("holds up when the text merely shifted around: whitespace, line breaks and typography do not matter", () => {
    const link = planner.plan([next("tenant", "Dana O.", 'Dana   O.\n("Tenant")')], [prev("tenant", "Dana O.", 'Dana O. ("Tenant")', review())]).get("tenant")!;
    expect(link.carry).not.toBeNull();
  });

  it("goes back to pending when the evidence changed, but still links the previous value", () => {
    const link = planner.plan([next("due_date", "2025-11-13", "Due Date: 2025-11-13")], [prev("due_date", "2025-10-14", "Due Date: 2025-10-14", review())]).get("due_date")!;
    expect(link).toEqual({ prevValueId: "prev-due_date", carry: null });
  });

  it("goes back to pending when the same evidence now yields a different value", () => {
    const link = planner.plan([next("total", "6126.45", "Total Due: $5,230.29")], [prev("total", "5230.29", "Total Due: $5,230.29", review())]).get("total")!;
    expect(link.carry).toBeNull();
  });

  it("is case sensitive: changed capitalisation is a change", () => {
    expect(planner.plan([next("v", "ACME", "ACME LLC")], [prev("v", "ACME", "Acme LLC", review())]).get("v")!.carry).toBeNull();
  });

  it("nothing to carry when the previous value was never reviewed", () => {
    expect(planner.plan([next("a", "x", "q")], [prev("a", "x", "q", null)]).get("a")).toEqual({ prevValueId: "prev-a", carry: null });
  });

  describe("gaps are never carried", () => {
    it("a gap that was reviewed (confirmed missing) is pending again", () => {
      expect(planner.plan([next("income", null, null)], [prev("income", null, null, review())]).get("income")!.carry).toBeNull();
    });
    it("a value that became a gap, or a gap that became a value, is pending", () => {
      expect(planner.plan([next("a", null, null)], [prev("a", "x", "q", review())]).get("a")!.carry).toBeNull();
      expect(planner.plan([next("a", "x", "q")], [prev("a", null, null, review())]).get("a")!.carry).toBeNull();
    });
  });

  it("a field that did not exist before has no link", () => {
    expect(planner.plan([next("brand_new", "1", "q")], [prev("other", "1", "q", review())]).get("brand_new")).toEqual({ prevValueId: null, carry: null });
  });

  it("with carryReviews off (identical documents) it links but never carries", () => {
    const link = planner.plan([next("a", "x", "q")], [prev("a", "x", "q", review())], { carryReviews: false }).get("a")!;
    expect(link).toEqual({ prevValueId: "prev-a", carry: null });
  });

  it("plans every field independently: the invoice case, two changed and three kept", () => {
    const old = [
      prev("invoice_number", "INV-1", "Invoice Number: INV-1", review({ id: "r1" })),
      prev("issue_date", "2025-09-14", "Issue Date: 2025-09-14", review({ id: "r2" })),
      prev("due_date", "2025-10-14", "Due Date: 2025-10-14", review({ id: "r3" })),
      prev("vendor_name", "ACME", "ACME", review({ id: "r4" })),
      prev("total_amount", "5230.29", "Total Due: $5,230.29", review({ id: "r5" })),
    ];
    const links = planner.plan(
      [next("invoice_number", "INV-1", "Invoice Number: INV-1"), next("issue_date", "2025-09-14", "Issue Date: 2025-09-14"), next("due_date", "2025-11-13", "Due Date: 2025-11-13"), next("vendor_name", "ACME", "ACME"), next("total_amount", "6126.45", "Total Due: $6,126.45")],
      old,
    );
    const kept = [...links].filter(([, l]) => l.carry).map(([f]) => f);
    const pending = [...links].filter(([, l]) => !l.carry).map(([f]) => f);
    expect(kept).toEqual(["invoice_number", "issue_date", "vendor_name"]);
    expect(pending).toEqual(["due_date", "total_amount"]);
  });
});
