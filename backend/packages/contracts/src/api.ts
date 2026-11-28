import { extendZodWithOpenApi } from "@asteasolutions/zod-to-openapi";
import { z } from "zod";
import { DOCUMENT_TYPES } from "./index";

// Lets schemas carry a component name for the generated OpenAPI document.
extendZodWithOpenApi(z);

export const VERSION_STATUSES = ["awaiting_upload", "rejected", "queued", "extracting", "extracted", "failed"] as const;
export type VersionStatus = (typeof VERSION_STATUSES)[number];

export const VALUE_STATES = ["pending", "approved", "corrected", "carried_over"] as const;
export type ValueState = (typeof VALUE_STATES)[number];

const iso = z.string();

export const authUserSchema = z.object({ id: z.string(), email: z.string(), role: z.enum(["creator", "reviewer", "read_only"]) }).openapi("AuthUser");
export const authResponseSchema = z.object({ user: authUserSchema }).openapi("AuthResponse");

const reviewBase = z.object({
  id: z.string(),
  action: z.enum(["approved", "corrected", "carried_over"]),
  correctedValue: z.string().nullable(),
  note: z.string().nullable(),
  reviewerEmail: z.string().nullable(),
  carriedFromReviewId: z.string().nullable(),
  createdAt: iso,
});
// A named component must never also be used as .nullable(): the generator would mark the component itself nullable.
export const reviewSchema = reviewBase.openapi("Review");
export type ReviewView = z.infer<typeof reviewBase>;

/** The same field in the previous version, so a reviewer can see what changed and how it had been reviewed. */
export const previousValueSchema = z
  .object({
    versionNo: z.number(),
    /** What was extracted then. */
    value: z.string().nullable(),
    /** What it was after review (a correction, if there was one). */
    effectiveValue: z.string().nullable(),
    state: z.enum(VALUE_STATES),
    reviewerEmail: z.string().nullable(),
    /** True when the value or the evidence it came from differs from this version's. */
    changed: z.boolean(),
  })
  .openapi("PreviousValue");

export const valueSchema = z.object({
  id: z.string(),
  versionId: z.string(),
  field: z.string(),
  fieldType: z.enum(["string", "date", "money", "number", "percent"]),
  /** What the model extracted. Never changes. Null for a gap. */
  value: z.string().nullable(),
  evidence: z.string().nullable(),
  /** Offsets of the evidence inside the version's parsed text. */
  evidenceStart: z.number().nullable(),
  evidenceEnd: z.number().nullable(),
  isGap: z.boolean(),
  gapReason: z.string().nullable(),
  state: z.enum(VALUE_STATES),
  /** The correction if there is one, otherwise the extracted value. */
  effectiveValue: z.string().nullable(),
  review: reviewBase.nullable(),
  reviewHistory: z.array(reviewSchema),
  /** Null for the first version, or when the field did not exist before. */
  previous: previousValueSchema.nullable(),
}).openapi("Value");
export type ValueView = z.infer<typeof valueSchema>;

export const progressSchema = z.object({
  versionId: z.string(),
  versionNo: z.number(),
  total: z.number(),
  pending: z.number(),
  approved: z.number(),
  corrected: z.number(),
  carriedOver: z.number(),
}).openapi("Progress");
export type Progress = z.infer<typeof progressSchema>;

const versionSummaryBase = z.object({
  id: z.string(),
  versionNo: z.number(),
  filename: z.string(),
  sizeBytes: z.number(),
  status: z.enum(VERSION_STATUSES),
  error: z.string().nullable(),
  createdAt: iso,
  isLive: z.boolean(),
  isLatest: z.boolean(),
  progress: progressSchema,
});
export const versionSummarySchema = versionSummaryBase.openapi("VersionSummary");
export type VersionSummary = z.infer<typeof versionSummaryBase>;

export const documentSummarySchema = z.object({
  id: z.string(),
  type: z.enum(DOCUMENT_TYPES),
  title: z.string(),
  createdAt: iso,
  /** The newest version: what reviewers work on. */
  currentVersion: versionSummaryBase.nullable(),
  /** The newest version that has been fully reviewed, or null if none yet. */
  liveVersionNo: z.number().nullable(),
}).openapi("DocumentSummary");
export type DocumentSummary = z.infer<typeof documentSummarySchema>;

export const documentListSchema = z.object({ items: z.array(documentSummarySchema), total: z.number(), limit: z.number(), offset: z.number() }).openapi("DocumentList");
export const listQuerySchema = z.object({ limit: z.coerce.number().int().min(1).max(200).default(50), offset: z.coerce.number().int().min(0).default(0) });

export const documentDetailSchema = documentSummarySchema.extend({
  versions: z.array(versionSummarySchema),
  values: z.array(valueSchema),
}).openapi("DocumentDetail");
export type DocumentDetail = z.infer<typeof documentDetailSchema>;

export const versionDetailSchema = z.object({ documentId: z.string(), version: versionSummarySchema, values: z.array(valueSchema) }).openapi("VersionDetail");
export const versionTextSchema = z.object({ versionId: z.string(), text: z.string().nullable() }).openapi("VersionText");

export const reviewRequestSchema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("approve") }),
  z.object({ action: z.literal("correct"), value: z.string().trim().min(1).max(1000), note: z.string().trim().max(1000).optional() }),
]).openapi("ReviewRequest");
export type ReviewRequest = z.infer<typeof reviewRequestSchema>;

export const reviewResponseSchema = z.object({ value: valueSchema, progress: progressSchema, versionIsLive: z.boolean() }).openapi("ReviewResponse");
export type ReviewResponse = z.infer<typeof reviewResponseSchema>;

export const uploadTargetResponseSchema = z.object({
  documentId: z.string(),
  versionId: z.string(),
  versionNo: z.number(),
  upload: z.object({ url: z.string(), method: z.literal("PUT"), headers: z.record(z.string()), expiresAt: iso }),
}).openapi("UploadTargetResponse");
export const completionResponseSchema = z.object({ documentId: z.string(), versionId: z.string(), versionNo: z.number(), status: z.literal("queued"), alreadyCompleted: z.boolean() }).openapi("CompletionResponse");
export const retryResponseSchema = z.object({ versionId: z.string(), status: z.literal("queued") }).openapi("RetryResponse");
export const ingestResponseSchema = z.object({ documentId: z.string(), versionId: z.string(), versionNo: z.number(), status: z.literal("queued") }).openapi("IngestResponse");
export const errorResponseSchema = z.object({ statusCode: z.number(), message: z.union([z.string(), z.array(z.string())]).optional(), error: z.string().optional() }).openapi("ErrorResponse");

export const healthResponseSchema = z.object({ status: z.literal("ok") }).openapi("Health");
