import { randomUUID } from "node:crypto";

/** Unique per upload, so a retried upload never overwrites another object. */
export function buildVersionKey(documentId: string, versionNo: number): string {
  return `documents/${documentId}/v${versionNo}-${randomUUID()}.pdf`;
}
