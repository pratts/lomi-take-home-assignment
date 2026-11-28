import { api } from "./client";
import { ApiError } from "./errors";
import type { DocumentType, UploadTargetResponse } from "./types";

export interface NewDocumentInput {
  type: DocumentType;
  title: string;
  file: File;
}

/**
 * Signed-URL upload: reserve a version, PUT the bytes straight to the storage URL, then ask the
 * API to verify them and start extraction. The file never passes through the API server.
 */
async function putAndComplete(target: UploadTargetResponse, file: File): Promise<{ documentId: string; versionId: string }> {
  let res: Response;
  try {
    res = await fetch(target.upload.url, { method: target.upload.method, headers: target.upload.headers, body: file });
  } catch {
    throw new ApiError(0, "The file could not be uploaded. Check your connection and try again.");
  }
  if (!res.ok) throw new ApiError(res.status, `The file could not be uploaded (${res.status}).`);
  await api(`/versions/${target.versionId}/complete`, { method: "POST" });
  return { documentId: target.documentId, versionId: target.versionId };
}

export async function uploadNewDocument(input: NewDocumentInput) {
  const target = await api<UploadTargetResponse>("/uploads", { method: "POST", body: { type: input.type, title: input.title, filename: input.file.name, sizeBytes: input.file.size } });
  return putAndComplete(target, input.file);
}

export async function uploadNewVersion(documentId: string, file: File) {
  const target = await api<UploadTargetResponse>(`/documents/${encodeURIComponent(documentId)}/uploads`, { method: "POST", body: { filename: file.name, sizeBytes: file.size } });
  return putAndComplete(target, file);
}
