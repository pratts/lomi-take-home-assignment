import { Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import type { ValidatedValue } from "./evidence-validator";

/** Persists extraction outcomes. Each method is one transaction and is safe to run twice. */
@Injectable()
export class ExtractionWriter {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Stores the values and marks the version extracted atomically. The version must still be
   * `extracting`: if another worker already finished it, nothing is written (no duplicates).
   * UNIQUE(version_id, field) with skipDuplicates is a second line of defence.
   */
  async complete(versionId: string, jobId: string, values: ValidatedValue[]): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const flipped = await tx.documentVersion.updateMany({ where: { id: versionId, status: "extracting" }, data: { status: "extracted", error: null } });
      if (flipped.count === 0) return false;
      await tx.extractedValue.createMany({ data: values.map((v) => ({ ...v, versionId })), skipDuplicates: true });
      await tx.extractionJob.update({ where: { id: jobId }, data: { status: "succeeded", leaseUntil: null, error: null } });
      return true;
    });
  }

  /** Failure is a state: the version and job are marked failed (retryable), with the reason kept. */
  async fail(versionId: string, jobId: string, message: string): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const flipped = await tx.documentVersion.updateMany({ where: { id: versionId, status: "extracting" }, data: { status: "failed", error: message } });
      if (flipped.count === 0) return false;
      await tx.extractionJob.update({ where: { id: jobId }, data: { status: "failed", leaseUntil: null, error: message } });
      return true;
    });
  }
}
