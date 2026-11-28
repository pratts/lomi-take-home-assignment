import "./extend-zod";
import { z } from "zod";
import {
  authResponseSchema, completionResponseSchema, createUploadSchema, createVersionUploadSchema, documentDetailSchema, documentListSchema, errorResponseSchema, healthResponseSchema, ingestResponseSchema, listQuerySchema,
  loginSchema, progressSchema, retryResponseSchema, reviewRequestSchema, reviewResponseSchema, uploadTargetResponseSchema, versionDetailSchema, versionSummarySchema, versionTextSchema,
  DOCUMENT_TYPES, type Role,
} from "@app/contracts";

export type Method = "get" | "post";

export interface RouteDoc {
  method: Method;
  /** Express/Nest style: `/documents/:id`. */
  path: string;
  summary: string;
  tag: string;
  /** Minimum role. "public" routes need no cookie. Must equal the @MinRole on the controller (a test enforces it). */
  access: Role | "public";
  params?: Record<string, z.ZodTypeAny>;
  query?: z.ZodObject<z.ZodRawShape>;
  body?: z.ZodTypeAny;
  multipart?: z.ZodObject<z.ZodRawShape>;
  responses: Record<number, z.ZodTypeAny | string>;
}

const idParam = { id: z.string().describe("Document id") };
const uuidParam = (what: string) => ({ id: z.string().uuid().describe(what) });
const binary = z.any().openapi({ type: "string", format: "binary" });
const noContent = "No content";

export const ROUTES: RouteDoc[] = [
  { method: "get", path: "/health", summary: "Liveness and database reachability.", tag: "System", access: "public", responses: { 200: healthResponseSchema, 503: errorResponseSchema } },
  { method: "post", path: "/auth/login", summary: "Log in. Sets httpOnly access and refresh cookies.", tag: "Auth", access: "public", body: loginSchema, responses: { 200: authResponseSchema, 401: errorResponseSchema } },
  { method: "post", path: "/auth/refresh", summary: "Rotate the refresh cookie and issue a new access cookie.", tag: "Auth", access: "public", responses: { 200: authResponseSchema, 401: errorResponseSchema } },
  { method: "post", path: "/auth/logout", summary: "Revoke the session and clear the cookies.", tag: "Auth", access: "public", responses: { 204: noContent } },
  { method: "get", path: "/auth/me", summary: "The signed-in user, read from the access token.", tag: "Auth", access: "read_only", responses: { 200: authResponseSchema, 401: errorResponseSchema } },

  { method: "get", path: "/documents", summary: "List documents with their current version, status and review progress.", tag: "Documents", access: "read_only", query: listQuerySchema, responses: { 200: documentListSchema, 400: errorResponseSchema } },
  { method: "get", path: "/documents/:id", summary: "A document with its current version's values and all versions.", tag: "Documents", access: "read_only", params: idParam, responses: { 200: documentDetailSchema, 404: errorResponseSchema } },
  { method: "get", path: "/documents/:id/versions", summary: "Version history, newest first.", tag: "Documents", access: "read_only", params: idParam, responses: { 200: z.array(versionSummarySchema), 404: errorResponseSchema } },
  { method: "get", path: "/documents/:id/progress", summary: "Counts of pending / approved / corrected / carried-over values.", tag: "Documents", access: "read_only", params: idParam, query: z.object({ version: z.coerce.number().int().optional().describe("Version number; defaults to the current version") }), responses: { 200: progressSchema, 404: errorResponseSchema } },
  {
    method: "post", path: "/documents", summary: "Upload a PDF through the API (multipart). Prefer the signed-URL flow for browsers.", tag: "Uploads", access: "creator",
    multipart: z.object({ type: z.enum(DOCUMENT_TYPES), title: z.string().optional(), file: binary }), responses: { 201: ingestResponseSchema, 422: errorResponseSchema },
  },
  { method: "post", path: "/documents/:id/versions", summary: "Upload a new version of a document (multipart).", tag: "Uploads", access: "creator", params: idParam, multipart: z.object({ file: binary }), responses: { 201: ingestResponseSchema, 404: errorResponseSchema, 422: errorResponseSchema } },

  { method: "post", path: "/uploads", summary: "Reserve a new document and get a signed URL to PUT the file to.", tag: "Uploads", access: "creator", body: createUploadSchema, responses: { 201: uploadTargetResponseSchema, 400: errorResponseSchema } },
  { method: "post", path: "/documents/:id/uploads", summary: "Reserve a new version and get a signed URL to PUT the file to.", tag: "Uploads", access: "creator", params: idParam, body: createVersionUploadSchema, responses: { 201: uploadTargetResponseSchema, 404: errorResponseSchema } },
  { method: "post", path: "/versions/:id/complete", summary: "Verify the uploaded file and start extraction. Safe to call twice.", tag: "Uploads", access: "creator", params: uuidParam("Version id"), responses: { 200: completionResponseSchema, 409: errorResponseSchema, 422: errorResponseSchema } },

  { method: "get", path: "/versions/:id", summary: "One version with its values and reviews (also for older versions).", tag: "Versions", access: "read_only", params: uuidParam("Version id"), responses: { 200: versionDetailSchema, 404: errorResponseSchema } },
  { method: "get", path: "/versions/:id/text", summary: "The parsed text the evidence offsets refer to.", tag: "Versions", access: "read_only", params: uuidParam("Version id"), responses: { 200: versionTextSchema, 404: errorResponseSchema } },
  { method: "post", path: "/versions/:id/retry", summary: "Re-queue a failed extraction.", tag: "Versions", access: "reviewer", params: uuidParam("Version id"), responses: { 202: retryResponseSchema, 409: errorResponseSchema } },

  { method: "post", path: "/values/:id/review", summary: "Approve a value as-is, or correct it. The extracted value is never overwritten.", tag: "Reviews", access: "reviewer", params: uuidParam("Value id"), body: reviewRequestSchema, responses: { 200: reviewResponseSchema, 400: errorResponseSchema, 409: errorResponseSchema } },
];
