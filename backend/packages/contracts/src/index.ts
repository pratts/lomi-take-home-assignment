import { z } from "zod";

export const ROLES = ["creator", "reviewer", "read_only"] as const;
export type Role = (typeof ROLES)[number];

/** Higher number = more privileges. creator > reviewer > read_only. */
export const ROLE_LEVEL: Record<Role, number> = { read_only: 1, reviewer: 2, creator: 3 };

export const loginSchema = z.object({
  email: z.string().email().max(254),
  password: z.string().min(1).max(256),
});
export type LoginDto = z.infer<typeof loginSchema>;

export interface AccessTokenPayload {
  sub: string;
  email: string;
  role: Role;
}

export interface AuthUser {
  id: string;
  email: string;
  role: Role;
}

export const DOCUMENT_TYPES = ["invoice", "lease", "market_report"] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];

export const EXTRACTION_QUEUE = "extraction";
export interface ExtractionJobData {
  versionId: string;
}
/** Deterministic id so enqueueing the same version twice is a no-op. (BullMQ ids cannot contain ':'.) */
export const extractionJobId = (versionId: string): string => `extract-${versionId}`;

export const createUploadSchema = z.object({
  type: z.enum(DOCUMENT_TYPES),
  title: z.string().trim().min(1).max(200),
  filename: z.string().trim().min(1).max(255),
  sizeBytes: z.number().int().positive(),
});
export type CreateUploadDto = z.infer<typeof createUploadSchema>;

export const createVersionUploadSchema = createUploadSchema.pick({ filename: true, sizeBytes: true });
export type CreateVersionUploadDto = z.infer<typeof createVersionUploadSchema>;

export const multipartDocumentSchema = z.object({
  type: z.enum(DOCUMENT_TYPES),
  title: z.string().trim().min(1).max(200).optional(),
});

export type FieldType = "string" | "date" | "money" | "number" | "percent";
export interface FieldSpec {
  field: string;
  type: FieldType;
}

/** Fields to extract per document type. Mirrors fixtures/expected-fields.json (a test keeps them in sync). */
export const DOCUMENT_FIELDS: Record<DocumentType, FieldSpec[]> = {
  invoice: [
    { field: "invoice_number", type: "string" },
    { field: "issue_date", type: "date" },
    { field: "due_date", type: "date" },
    { field: "vendor_name", type: "string" },
    { field: "total_amount", type: "money" },
  ],
  lease: [
    { field: "tenant_name", type: "string" },
    { field: "monthly_rent", type: "money" },
    { field: "security_deposit", type: "money" },
    { field: "lease_start", type: "date" },
    { field: "term_months", type: "number" },
  ],
  market_report: [
    { field: "report_quarter", type: "string" },
    { field: "market_area", type: "string" },
    { field: "vacancy_rate", type: "percent" },
    { field: "average_rent_1br", type: "money" },
    { field: "year_over_year_rent_growth", type: "percent" },
    { field: "median_household_income", type: "money" },
  ],
};
