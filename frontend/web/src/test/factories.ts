import type { AuthUser, DocumentDetail, DocumentSummary, Progress, Role, Value, VersionSummary } from "../api/types";

export const progress = (over: Partial<Progress> = {}): Progress => ({ versionId: "ver-1", versionNo: 1, total: 5, pending: 5, approved: 0, corrected: 0, carriedOver: 0, ...over });

export const version = (over: Partial<VersionSummary> = {}): VersionSummary => ({
  id: "ver-1", versionNo: 1, filename: "invoice.pdf", sizeBytes: 1000, status: "extracted", error: null, createdAt: "2026-01-02T10:00:00Z", isLive: false, isLatest: true, progress: progress(), ...over,
});

export const value = (over: Partial<Value> = {}): Value => ({
  id: "val-1", versionId: "ver-1", field: "total_amount", fieldType: "money", value: "5230.29", evidence: "Total Due: $5,230.29", evidenceStart: 10, evidenceEnd: 30, isGap: false, gapReason: null,
  state: "pending", effectiveValue: "5230.29", review: null, reviewHistory: [], previous: null, ...over,
});

export const summary = (over: Partial<DocumentSummary> = {}): DocumentSummary => ({
  id: "doc-1", type: "invoice", title: "Invoice A", createdAt: "2026-01-02T10:00:00Z", currentVersion: version(), liveVersionNo: null, ...over,
});

export const detail = (over: Partial<DocumentDetail> = {}): DocumentDetail => ({ ...summary(), versions: [version()], values: [value()], ...over });

export const user = (role: Role = "reviewer"): AuthUser => ({ id: "u1", email: `${role}@test.com`, role });
