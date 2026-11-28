import { ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { AuditService } from "../audit/audit.service";
import { PrismaService } from "../prisma/prisma.service";
import { ExtractionQueue } from "../queue/extraction-queue.service";

export interface RetryResult {
  versionId: string;
  status: "queued";
}

/** Puts a failed extraction back in the queue. Only `failed` versions can be retried. */
@Injectable()
export class ExtractionRetryService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly queue: ExtractionQueue,
    private readonly audit: AuditService,
  ) {}

  async retry(versionId: string, userId: string): Promise<RetryResult> {
    const version = await this.prisma.documentVersion.findUnique({ where: { id: versionId }, select: { id: true, status: true, uploadStatus: true } });
    if (!version) throw new NotFoundException("Version not found");

    await this.prisma.$transaction(async (tx) => {
      // Conditional update: two people clicking Retry at once only re-queue it once.
      const flipped = await tx.documentVersion.updateMany({ where: { id: versionId, status: "failed", uploadStatus: "verified" }, data: { status: "queued", error: null } });
      if (flipped.count === 0) throw new ConflictException(`Only failed versions can be retried (this one is ${version.uploadStatus === "verified" ? version.status : version.uploadStatus})`);
      const job = await tx.extractionJob.updateMany({ where: { versionId }, data: { status: "queued", attempts: 0, error: null, leaseUntil: null } });
      if (job.count === 0) await tx.extractionJob.create({ data: { versionId } });
    });

    await this.audit.record({ actorId: userId, action: "extraction.retry", entity: "document_version", entityId: versionId });
    await this.queue.enqueue(versionId);
    return { versionId, status: "queued" };
  }
}
