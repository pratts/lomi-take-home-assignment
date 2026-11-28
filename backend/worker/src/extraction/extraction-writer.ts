import { randomUUID } from "node:crypto";
import { Injectable } from "@nestjs/common";
import { markLiveIfFullyReviewed } from "@app/db";
import type { FieldLink } from "../carry-over/carry-over-planner";
import { PrismaService } from "../prisma/prisma.service";
import type { ValidatedValue } from "./evidence-validator";

/** Persists extraction outcomes. Each method is one transaction and is safe to run twice. */
@Injectable()
export class ExtractionWriter {
  constructor(private readonly prisma: PrismaService) {}

  /**
   * Stores the values and marks the version extracted atomically, together with any reviews carried
   * over from the previous version, and makes the version live if that left nothing to review.
   * The version must still be `extracting`: if another worker already finished it, nothing is written
   * (no duplicates). UNIQUE(version_id, field) with skipDuplicates is a second line of defence.
   */
  async complete(versionId: string, jobId: string, values: ValidatedValue[], links: Map<string, FieldLink> = new Map()): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const flipped = await tx.documentVersion.updateMany({ where: { id: versionId, status: "extracting" }, data: { status: "extracted", error: null } });
      if (flipped.count === 0) return false;

      const rows = values.map((v) => ({ ...v, id: randomUUID(), versionId, prevValueId: links.get(v.field)?.prevValueId ?? null }));
      await tx.extractedValue.createMany({ data: rows, skipDuplicates: true });

      const carried = rows.flatMap((r) => {
        const c = links.get(r.field)?.carry;
        return c ? [{ versionId, valueId: r.id, reviewerId: c.reviewerId, action: c.action, correctedValue: c.correctedValue, note: c.note, carriedFromReviewId: c.carriedFromReviewId }] : [];
      });
      if (carried.length > 0) await tx.review.createMany({ data: carried });

      await tx.extractionJob.update({ where: { id: jobId }, data: { status: "succeeded", leaseUntil: null, error: null } });
      await markLiveIfFullyReviewed(tx, versionId);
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
