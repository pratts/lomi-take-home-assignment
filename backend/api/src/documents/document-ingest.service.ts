import { Inject, Injectable } from "@nestjs/common";
import type { StorageAdapter } from "@app/storage";
import { AuditService } from "../audit/audit.service";
import { RuntimeConfig } from "../config/runtime-config";
import { ExtractionQueue } from "../queue/extraction-queue.service";
import { STORAGE } from "../storage/storage.tokens";
import { verifyPdf } from "./pdf-verifier";
import { VersionRegistry, type OpenedVersion } from "./version-registry.service";

export interface IngestResult {
  documentId: string;
  versionId: string;
  versionNo: number;
  status: "queued";
}

/** Server-side ingestion: the file already passed through the API (multipart upload or seeding). */
@Injectable()
export class DocumentIngestService {
  constructor(
    private readonly registry: VersionRegistry,
    private readonly queue: ExtractionQueue,
    private readonly audit: AuditService,
    private readonly config: RuntimeConfig,
    @Inject(STORAGE) private readonly storage: StorageAdapter,
  ) {}

  async ingestNewDocument(input: { id?: string; type: string; title: string; filename: string; data: Buffer; userId?: string }): Promise<IngestResult> {
    const check = verifyPdf(input.data, { maxBytes: this.config.maxUploadBytes });
    const opened = await this.registry.openDocument({ id: input.id, type: input.type, title: input.title, filename: input.filename, sizeBytes: check.sizeBytes, createdBy: input.userId });
    return this.store(opened, input.data, input.userId);
  }

  async ingestNewVersion(documentId: string, input: { filename: string; data: Buffer; userId?: string }): Promise<IngestResult> {
    const check = verifyPdf(input.data, { maxBytes: this.config.maxUploadBytes });
    const opened = await this.registry.openVersion(documentId, { filename: input.filename, sizeBytes: check.sizeBytes, uploadedBy: input.userId });
    return this.store(opened, input.data, input.userId);
  }

  private async store(opened: OpenedVersion, data: Buffer, userId?: string): Promise<IngestResult> {
    // If the write fails the version stays awaiting_upload and the expiry sweeper rejects it.
    await this.storage.put(opened.fileKey, data);
    const check = verifyPdf(data, { maxBytes: this.config.maxUploadBytes });
    const { created } = await this.registry.commitVerified(opened.versionId, check);
    if (created) {
      await this.audit.record({ actorId: userId, action: "version.ingested", entity: "document_version", entityId: opened.versionId, payload: { documentId: opened.documentId, versionNo: opened.versionNo, sizeBytes: check.sizeBytes } });
      await this.queue.enqueue(opened.versionId);
    }
    return { documentId: opened.documentId, versionId: opened.versionId, versionNo: opened.versionNo, status: "queued" };
  }
}
