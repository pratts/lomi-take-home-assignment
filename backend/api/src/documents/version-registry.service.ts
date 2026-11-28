import { randomUUID } from "node:crypto";
import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import type { DocumentVersion } from "@app/db";
import { PrismaService } from "../prisma/prisma.service";
import { RuntimeConfig } from "../config/runtime-config";
import { buildVersionKey } from "./storage-key";

export interface OpenedVersion {
  documentId: string;
  versionId: string;
  versionNo: number;
  fileKey: string;
  expiresAt: Date;
}

/** Owns the document / version / job rows of the upload lifecycle. Knows nothing about files. */
@Injectable()
export class VersionRegistry {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: RuntimeConfig,
  ) {}

  async openDocument(input: { id?: string; type: string; title: string; filename: string; sizeBytes: number; createdBy?: string }): Promise<OpenedVersion> {
    const documentId = input.id ?? `doc-${randomUUID()}`;
    if (await this.prisma.document.findUnique({ where: { id: documentId }, select: { id: true } })) {
      throw new ConflictException(`Document ${documentId} already exists`);
    }
    const versionNo = 1;
    const fileKey = buildVersionKey(documentId, versionNo);
    const expiresAt = this.expiry();
    const version = await this.prisma.$transaction(async (tx) => {
      await tx.document.create({ data: { id: documentId, type: input.type, title: input.title, createdBy: input.createdBy } });
      return tx.documentVersion.create({
        data: { documentId, versionNo, filename: input.filename, fileKey, sizeBytes: input.sizeBytes, uploadedBy: input.createdBy, uploadExpiresAt: expiresAt },
      });
    });
    return { documentId, versionId: version.id, versionNo, fileKey, expiresAt };
  }

  async openVersion(documentId: string, input: { filename: string; sizeBytes: number; uploadedBy?: string }): Promise<OpenedVersion> {
    const expiresAt = this.expiry();
    return this.prisma.$transaction(async (tx) => {
      // Serialises concurrent uploads to the same document so version numbers never collide.
      const locked = await tx.$queryRaw<Array<{ id: string }>>`SELECT id FROM documents WHERE id = ${documentId} FOR UPDATE`;
      if (locked.length === 0) throw new NotFoundException(`Document ${documentId} not found`);
      const last = await tx.documentVersion.aggregate({ where: { documentId }, _max: { versionNo: true } });
      const versionNo = (last._max.versionNo ?? 0) + 1;
      const fileKey = buildVersionKey(documentId, versionNo);
      const version = await tx.documentVersion.create({
        data: { documentId, versionNo, filename: input.filename, fileKey, sizeBytes: input.sizeBytes, uploadedBy: input.uploadedBy, uploadExpiresAt: expiresAt },
      });
      return { documentId, versionId: version.id, versionNo, fileKey, expiresAt };
    });
  }

  findVersion(versionId: string): Promise<DocumentVersion | null> {
    return this.prisma.documentVersion.findUnique({ where: { id: versionId } });
  }

  /**
   * Marks the upload verified and creates the extraction job in one transaction.
   * Returns created=false when another caller already completed it (idempotent).
   */
  async commitVerified(versionId: string, info: { sizeBytes: number; sha256: string }): Promise<{ created: boolean }> {
    return this.prisma.$transaction(async (tx) => {
      const claimed = await tx.documentVersion.updateMany({
        where: { id: versionId, uploadStatus: "awaiting_upload" },
        data: { uploadStatus: "verified", sizeBytes: info.sizeBytes, sha256: info.sha256, uploadExpiresAt: null },
      });
      if (claimed.count === 0) return { created: false };

      const version = await tx.documentVersion.findUniqueOrThrow({ where: { id: versionId } });
      const doc = await tx.document.findUniqueOrThrow({ where: { id: version.documentId }, include: { latestVersion: true } });
      if (version.versionNo > (doc.latestVersion?.versionNo ?? 0)) {
        await tx.document.update({ where: { id: doc.id }, data: { latestVersionId: versionId } });
      }
      await tx.extractionJob.create({ data: { versionId } });
      return { created: true };
    });
  }

  /** Returns false when the version was no longer awaiting upload. */
  async reject(versionId: string, reason: string): Promise<boolean> {
    const res = await this.prisma.documentVersion.updateMany({
      where: { id: versionId, uploadStatus: "awaiting_upload" },
      data: { uploadStatus: "rejected", error: reason, uploadExpiresAt: null },
    });
    return res.count > 0;
  }

  private expiry(): Date {
    return new Date(Date.now() + this.config.uploadUrlTtlSeconds * 1000);
  }
}
