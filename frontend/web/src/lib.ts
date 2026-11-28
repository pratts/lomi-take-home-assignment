import type { DocumentSummary, DocumentType, Value, ValueState, VersionStatus } from "./api/types";

export const humanize = (field: string): string => {
  const words = field.replace(/_/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
};

export const TYPE_LABEL: Record<DocumentType, string> = { invoice: "Invoice", lease: "Lease", market_report: "Market report" };

export const STATUS_LABEL: Record<VersionStatus, string> = {
  awaiting_upload: "Uploading",
  rejected: "Upload rejected",
  queued: "Queued",
  extracting: "Extracting",
  extracted: "Extracted",
  failed: "Failed",
};

export const STATE_LABEL: Record<ValueState, string> = { pending: "Needs review", approved: "Approved", corrected: "Corrected", carried_over: "Carried over" };

/** Readable form of a stored plain value. The stored/edited value stays plain. */
export function formatValue(type: Value["fieldType"], value: string | null): string {
  if (value === null || value === "") return "—";
  const n = Number(value);
  if (Number.isNaN(n)) return value;
  if (type === "money") return n.toLocaleString("en-US", { style: "currency", currency: "USD" });
  if (type === "percent") return `${value}%`;
  return value;
}

export const INPUT_HINT: Record<Value["fieldType"], string> = {
  string: "Text exactly as it should read",
  date: "YYYY-MM-DD, e.g. 2025-09-14",
  money: "Plain number, e.g. 2350.00",
  number: "Plain number, e.g. 24",
  percent: "Plain number without %, e.g. 4.2",
};

/** Mirrors the server's rule so mistakes are caught before the round trip. The server is still the authority. */
export function validateInput(type: Value["fieldType"], value: string): string | null {
  const v = value.trim();
  if (!v) return "Enter a value";
  if (type === "date") {
    const d = new Date(`${v}T00:00:00Z`);
    return /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(d.getTime()) && d.toISOString().startsWith(v) ? null : "Use the format YYYY-MM-DD";
  }
  if (type === "money" || type === "number" || type === "percent") return /^-?\d+(\.\d+)?$/.test(v) ? null : "Enter a plain number, without symbols or commas";
  return null;
}

export type Attention = "review" | "failed" | "processing" | "done" | "other";

/** What a person has to do about a document. Drives both the sort order and the summary strip. */
export function attentionOf(doc: DocumentSummary): Attention {
  const v = doc.currentVersion;
  if (!v) return "other";
  if (v.status === "failed") return "failed";
  if (v.status === "queued" || v.status === "extracting" || v.status === "awaiting_upload") return "processing";
  if (v.status === "extracted") return v.progress.pending > 0 ? "review" : "done";
  return "other";
}

const RANK: Record<Attention, number> = { review: 0, failed: 1, processing: 2, done: 3, other: 4 };

export const byAttention = (a: DocumentSummary, b: DocumentSummary): number =>
  RANK[attentionOf(a)] - RANK[attentionOf(b)] || b.createdAt.localeCompare(a.createdAt);

export const formatDate = (iso: string): string => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
