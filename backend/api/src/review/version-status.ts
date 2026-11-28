import type { UploadStatus, VersionStatus as DbVersionStatus } from "@app/db";
import type { VersionStatus } from "@app/contracts";

/**
 * The one status users see. Upload problems take precedence over extraction status, because
 * a version that never finished uploading has no meaningful extraction state.
 */
export function deriveStatus(v: { uploadStatus: UploadStatus; status: DbVersionStatus }): VersionStatus {
  if (v.uploadStatus === "rejected") return "rejected";
  if (v.uploadStatus !== "verified") return "awaiting_upload";
  return v.status;
}
