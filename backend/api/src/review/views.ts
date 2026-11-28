import { DOCUMENT_FIELDS, type DocumentType, type FieldType, type Progress, type ReviewView, type ValueState, type ValueView, type VersionSummary } from "@app/contracts";
import type { DocumentVersion, ExtractedValue, Review } from "@app/db";
import { deriveStatus } from "./version-status";

export type ReviewWithReviewer = Review & { reviewer: { email: string } | null };
export type ValueWithReviews = ExtractedValue & {
  reviews: ReviewWithReviewer[];
  prevValue?: (ExtractedValue & { version: { versionNo: number }; reviews: ReviewWithReviewer[] }) | null;
};

/** What to load so a value can be shown with its reviews and its previous-version counterpart. */
export const valueInclude = {
  reviews: { include: { reviewer: { select: { email: true } } } },
  prevValue: { include: { version: { select: { versionNo: true } }, reviews: { include: { reviewer: { select: { email: true } } } } } },
} as const;

/** Newest first. createdAt can tie within a transaction batch, so id breaks the tie deterministically. */
export function newestFirst<T extends { createdAt: Date; id: string }>(rows: T[]): T[] {
  return [...rows].sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || (a.id < b.id ? 1 : -1));
}

export function toReviewView(r: ReviewWithReviewer): ReviewView {
  return {
    id: r.id,
    action: r.action,
    correctedValue: r.correctedValue,
    note: r.note,
    reviewerEmail: r.reviewer?.email ?? null,
    carriedFromReviewId: r.carriedFromReviewId,
    createdAt: r.createdAt.toISOString(),
  };
}

export function fieldTypeOf(documentType: string, field: string): FieldType {
  return DOCUMENT_FIELDS[documentType as DocumentType]?.find((f) => f.field === field)?.type ?? "string";
}

/** Fields appear in the order the document type defines them, so the UI is stable between versions. */
export function fieldOrder(documentType: string): (field: string) => number {
  const order = DOCUMENT_FIELDS[documentType as DocumentType]?.map((f) => f.field) ?? [];
  return (field) => {
    const i = order.indexOf(field);
    return i === -1 ? order.length : i;
  };
}

function toPrevious(v: ValueWithReviews): ValueView["previous"] {
  const p = v.prevValue;
  if (!p) return null;
  const last = newestFirst(p.reviews).map(toReviewView)[0] ?? null;
  return {
    versionNo: p.version.versionNo,
    value: p.value,
    effectiveValue: last?.correctedValue ?? p.value,
    state: last ? last.action : "pending",
    reviewerEmail: last?.reviewerEmail ?? null,
    changed: !(v.value === p.value && v.evidenceHash === p.evidenceHash),
  };
}

export function toValueView(v: ValueWithReviews, documentType: string): ValueView {
  const history = newestFirst(v.reviews).map(toReviewView);
  const review = history[0] ?? null;
  const state: ValueState = review ? review.action : "pending";
  return {
    id: v.id,
    versionId: v.versionId,
    field: v.field,
    fieldType: fieldTypeOf(documentType, v.field),
    value: v.value,
    evidence: v.evidence,
    evidenceStart: v.evidenceStart,
    evidenceEnd: v.evidenceEnd,
    isGap: v.isGap,
    gapReason: v.gapReason,
    state,
    effectiveValue: review?.correctedValue ?? v.value,
    review,
    reviewHistory: history,
    previous: toPrevious(v),
  };
}

export function toVersionSummary(v: DocumentVersion, ctx: { isLive: boolean; isLatest: boolean; progress: Progress }): VersionSummary {
  return {
    id: v.id,
    versionNo: v.versionNo,
    filename: v.filename,
    sizeBytes: Number(v.sizeBytes),
    status: deriveStatus(v),
    error: v.error,
    createdAt: v.createdAt.toISOString(),
    isLive: ctx.isLive,
    isLatest: ctx.isLatest,
    progress: ctx.progress,
  };
}
