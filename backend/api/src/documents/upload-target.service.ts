import { Inject, Injectable } from "@nestjs/common";
import type { CreateUploadDto, CreateVersionUploadDto } from "@app/contracts";
import type { StorageAdapter, UploadTarget } from "@app/storage";
import { AuditService } from "../audit/audit.service";
import { RuntimeConfig } from "../config/runtime-config";
import { STORAGE } from "../storage/storage.tokens";
import { UnprocessableEntityException } from "@nestjs/common";
import { VersionRegistry, type OpenedVersion } from "./version-registry.service";

export interface UploadTargetResult {
  documentId: string;
  versionId: string;
  versionNo: number;
  upload: UploadTarget;
}

/** First half of the signed-URL flow: reserve a version and hand the client a place to upload. */
@Injectable()
export class UploadTargetService {
  constructor(
    private readonly registry: VersionRegistry,
    private readonly audit: AuditService,
    private readonly config: RuntimeConfig,
    @Inject(STORAGE) private readonly storage: StorageAdapter,
  ) {}

  async forNewDocument(dto: CreateUploadDto, userId: string): Promise<UploadTargetResult> {
    this.assertSize(dto.sizeBytes);
    const opened = await this.registry.openDocument({ type: dto.type, title: dto.title, filename: dto.filename, sizeBytes: dto.sizeBytes, createdBy: userId });
    return this.target(opened, dto.sizeBytes, userId);
  }

  async forNewVersion(documentId: string, dto: CreateVersionUploadDto, userId: string): Promise<UploadTargetResult> {
    this.assertSize(dto.sizeBytes);
    const opened = await this.registry.openVersion(documentId, { filename: dto.filename, sizeBytes: dto.sizeBytes, uploadedBy: userId });
    return this.target(opened, dto.sizeBytes, userId);
  }

  private async target(opened: OpenedVersion, sizeBytes: number, userId: string): Promise<UploadTargetResult> {
    const upload = await this.storage.createUploadTarget({ key: opened.fileKey, sizeBytes, ttlSeconds: this.config.uploadUrlTtlSeconds });
    await this.audit.record({ actorId: userId, action: "upload.target_created", entity: "document_version", entityId: opened.versionId, payload: { documentId: opened.documentId, versionNo: opened.versionNo, sizeBytes } });
    return { documentId: opened.documentId, versionId: opened.versionId, versionNo: opened.versionNo, upload };
  }

  private assertSize(sizeBytes: number): void {
    if (sizeBytes > this.config.maxUploadBytes) {
      throw new UnprocessableEntityException(`File exceeds the ${this.config.maxUploadBytes} byte limit`);
    }
  }
}
