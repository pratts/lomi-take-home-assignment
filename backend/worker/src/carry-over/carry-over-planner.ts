import { Injectable } from "@nestjs/common";
import type { ReviewAction } from "@app/db";
import type { ValidatedValue } from "../extraction/evidence-validator";

export interface PreviousReview {
  id: string;
  reviewerId: string | null;
  action: ReviewAction;
  correctedValue: string | null;
  note: string | null;
}

export interface PreviousValue {
  id: string;
  field: string;
  value: string | null;
  evidence: string | null;
  evidenceHash: string | null;
  isGap: boolean;
  gapReason: string | null;
  /** The value's newest review, if any. */
  latestReview: PreviousReview | null;
}

export interface CarriedReview {
  reviewerId: string | null;
  action: "carried_over";
  correctedValue: string | null;
  note: string | null;
  carriedFromReviewId: string;
}

export interface FieldLink {
  /** The previous version's value for the same field, whether or not it changed. */
  prevValueId: string | null;
  /** The review to keep, when the value did not change and had been reviewed. */
  carry: CarriedReview | null;
}

export interface CarryOverOptions {
  /**
   * Keep reviews for values whose evidence is unchanged. Default true. The identical-document path
   * turns it off so those documents still go through review (an auto-approve setting is planned).
   */
  carryReviews?: boolean;
}

/**
 * Decides, field by field, what a new version inherits from the previous one.
 *
 * A review is kept only when the thing that was reviewed has not changed: the extracted value is
 * the same AND the evidence it came from is the same. "Same evidence" compares the hash of the
 * normalized quote (whitespace, line breaks and typography ignored), so a document whose text
 * merely shifted around keeps its reviews, while an edited sentence does not.
 *
 * Gaps are never carried: with no evidence there is nothing to compare, and "confirmed missing"
 * may no longer be true. They go back to pending.
 */
@Injectable()
export class CarryOverPlanner {
  plan(newValues: Array<Pick<ValidatedValue, "field" | "value" | "evidenceHash" | "isGap">>, previous: PreviousValue[], opts: CarryOverOptions = {}): Map<string, FieldLink> {
    const carryReviews = opts.carryReviews ?? true;
    const byField = new Map(previous.map((p) => [p.field, p]));
    const links = new Map<string, FieldLink>();
    for (const nv of newValues) {
      const prev = byField.get(nv.field);
      if (!prev) {
        links.set(nv.field, { prevValueId: null, carry: null });
        continue;
      }
      const unchanged = !nv.isGap && !prev.isGap && nv.evidenceHash !== null && nv.evidenceHash === prev.evidenceHash && nv.value === prev.value;
      const review = prev.latestReview;
      links.set(nv.field, {
        prevValueId: prev.id,
        carry: carryReviews && unchanged && review ? { reviewerId: review.reviewerId, action: "carried_over", correctedValue: review.correctedValue, note: review.note, carriedFromReviewId: review.id } : null,
      });
    }
    return links;
  }
}
