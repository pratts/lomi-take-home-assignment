import { Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import type { PreviousValue } from "./carry-over-planner";

export interface PreviousVersion {
  id: string;
  versionNo: number;
  textHash: string | null;
  values: PreviousValue[];
}

/** Finds what a new version is compared against: the most recent earlier version that finished extracting. */
@Injectable()
export class PreviousVersionLoader {
  constructor(private readonly prisma: PrismaService) {}

  async loadFor(versionId: string): Promise<PreviousVersion | null> {
    const current = await this.prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId }, select: { documentId: true, versionNo: true } });
    const prev = await this.prisma.documentVersion.findFirst({
      where: { documentId: current.documentId, versionNo: { lt: current.versionNo }, uploadStatus: "verified", status: "extracted" },
      orderBy: { versionNo: "desc" },
      include: { values: { include: { reviews: { orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 1 } } } },
    });
    if (!prev) return null;
    return {
      id: prev.id,
      versionNo: prev.versionNo,
      textHash: prev.textHash,
      values: prev.values.map((v) => ({
        id: v.id,
        field: v.field,
        value: v.value,
        evidence: v.evidence,
        evidenceHash: v.evidenceHash,
        isGap: v.isGap,
        gapReason: v.gapReason,
        latestReview: v.reviews[0] ? { id: v.reviews[0].id, reviewerId: v.reviews[0].reviewerId, action: v.reviews[0].action, correctedValue: v.reviews[0].correctedValue, note: v.reviews[0].note } : null,
      })),
    };
  }
}
