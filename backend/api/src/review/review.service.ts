import { BadRequestException, ConflictException, Injectable, NotFoundException } from "@nestjs/common";
import { markLiveIfFullyReviewed } from "@app/db";
import { fieldValueError, type ReviewRequest, type ReviewResponse } from "@app/contracts";
import { AuditService } from "../audit/audit.service";
import type { RequestUser } from "../auth/decorators/current-user";
import { PrismaService } from "../prisma/prisma.service";
import { ProgressService } from "./progress.service";
import { fieldTypeOf, toValueView, valueInclude } from "./views";
import { deriveStatus } from "./version-status";

/**
 * Records a reviewer's decision on one value. Reviews are append-only; the latest one wins and
 * the extracted value itself is never touched. A version goes live the moment its last value
 * has been reviewed.
 */
@Injectable()
export class ReviewService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly progress: ProgressService,
    private readonly audit: AuditService,
  ) {}

  async review(valueId: string, user: RequestUser, dto: ReviewRequest): Promise<ReviewResponse> {
    const result = await this.prisma.$transaction(async (tx) => {
      const value = await tx.extractedValue.findUnique({ where: { id: valueId }, include: { version: { include: { document: true } } } });
      if (!value) throw new NotFoundException("Value not found");
      const { version } = value;
      const doc = version.document;

      // One review at a time per version: otherwise the last two concurrent reviews could each
      // think the other value is still unreviewed and nobody would mark the version live.
      await tx.$queryRaw`SELECT id FROM document_versions WHERE id = ${version.id}::uuid FOR UPDATE`;

      if (deriveStatus(version) !== "extracted") throw new ConflictException("Values can only be reviewed after extraction has finished");
      if (doc.latestVersionId !== version.id) throw new ConflictException("Only the latest version of a document can be reviewed");

      const data = this.decision(value, dto);
      const newest = (await tx.review.findMany({ where: { valueId }, orderBy: [{ createdAt: "desc" }, { id: "desc" }], take: 1 }))[0];
      const repeat = newest && newest.reviewerId === user.id && newest.action === data.action && (newest.correctedValue ?? null) === (data.correctedValue ?? null) && (newest.note ?? null) === (data.note ?? null);
      if (!repeat) await tx.review.create({ data: { ...data, versionId: version.id, valueId, reviewerId: user.id } });

      const live = await markLiveIfFullyReviewed(tx, version.id);

      const fresh = await tx.extractedValue.findUniqueOrThrow({ where: { id: valueId }, include: valueInclude });
      return { view: toValueView(fresh, doc.type), version, documentId: doc.id, live, recorded: !repeat, action: data.action };
    });

    if (result.recorded) {
      await this.audit.record({ actorId: user.id, action: `review.${result.action}`, entity: "extracted_value", entityId: valueId, payload: { versionId: result.version.id, documentId: result.documentId } });
    }
    return { value: result.view, progress: await this.progress.forVersion(result.version), versionIsLive: result.live };
  }

  private decision(value: { value: string | null; isGap: boolean; field: string; version: { document: { type: string } } }, dto: ReviewRequest) {
    if (dto.action === "approve") return { action: "approved" as const, correctedValue: null, note: null };
    const error = fieldValueError(fieldTypeOf(value.version.document.type, value.field), dto.value);
    if (error) throw new BadRequestException(error);
    if (!value.isGap && dto.value === value.value) throw new BadRequestException("The correction equals the extracted value; approve it instead");
    return { action: "corrected" as const, correctedValue: dto.value, note: dto.note?.length ? dto.note : null };
  }
}
