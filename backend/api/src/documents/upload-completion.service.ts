import { ConflictException, HttpException, Inject, Injectable, NotFoundException } from "@nestjs/common";
import type { StorageAdapter } from "@app/storage";
import { AuditService } from "../audit/audit.service";
import { RuntimeConfig } from "../config/runtime-config";
import { ExtractionQueue } from "../queue/extraction-queue.service";
import { STORAGE } from "../storage/storage.tokens";
import { verifyPdf } from "./pdf-verifier";
import { VersionRegistry } from "./version-registry.service";

export interface CompletionResult {
  documentId: string;
  versionId: string;
  versionNo: number;
  status: "queued";
  alreadyCompleted: boolean;
}

/** Second half of the signed-URL flow: verify what the client uploaded, then start extraction. */
@Injectable()
export class UploadCompletionService {
  constructor(
    private readonly registry: VersionRegistry,
    private readonly queue: ExtractionQueue,
    private readonly audit: AuditService,
    private readonly config: RuntimeConfig,
    @Inject(STORAGE) private readonly storage: StorageAdapter,
  ) {}

  async complete(versionId: string, userId: string): Promise<CompletionResult> {
    const version = await this.registry.findVersion(versionId);
    if (!version) throw new NotFoundException("Version not found");
    const result = (alreadyCompleted: boolean): CompletionResult => ({ documentId: version.documentId, versionId, versionNo: version.versionNo, status: "queued", alreadyCompleted });

    if (version.uploadStatus === "verified") return result(true);
    if (version.uploadStatus === "rejected") throw new ConflictException(version.error ?? "Upload was rejected");

    const declared = Number(version.sizeBytes);
    const info = await this.storage.head(version.fileKey);
    if (!info) throw new ConflictException("Upload not received yet; PUT the file to the upload URL first");

    let check;
    try {
      if (info.sizeBytes !== declared) await Promise.reject(new HttpException(`Uploaded size ${info.sizeBytes} does not match declared size ${declared}`, 422));
      check = verifyPdf(await this.storage.read(version.fileKey), { maxBytes: this.config.maxUploadBytes, declaredSize: declared });
    } catch (err) {
      await this.registry.reject(versionId, err instanceof HttpException ? err.message : "Verification failed");
      await this.storage.delete(version.fileKey).catch(() => undefined);
      await this.audit.record({ actorId: userId, action: "upload.rejected", entity: "document_version", entityId: versionId, payload: { reason: (err as Error).message } });
      throw err;
    }

    const { created } = await this.registry.commitVerified(versionId, check);
    if (created) {
      await this.audit.record({ actorId: userId, action: "version.verified", entity: "document_version", entityId: versionId, payload: { sizeBytes: check.sizeBytes, sha256: check.sha256 } });
      await this.queue.enqueue(versionId);
    }
    return result(!created);
  }
}
