import { Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { WorkerConfig } from "../config/worker-config";

export type ClaimResult =
  | { kind: "claimed"; jobId: string; attempt: number }
  /** Queued, but an earlier version of the same document has not finished yet. Retried when it does. */
  | { kind: "blocked" }
  /** Nothing to do: already running elsewhere, finished, failed, or unknown. */
  | { kind: "unavailable" };

/**
 * Decides who may run a job. The claim is one atomic UPDATE, so of any number of workers
 * (or duplicate queue deliveries) racing for the same version exactly one wins.
 *
 * A job is claimable when it is queued, or running with an expired lease (crashed worker),
 * and no earlier version of the same document is still queued or extracting: a version's
 * carry-over needs the previous version's values to be final, so versions run in order.
 */
@Injectable()
export class JobClaimer {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: WorkerConfig,
  ) {}

  async claim(versionId: string): Promise<ClaimResult> {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string; attempts: number }>>`
        UPDATE extraction_jobs AS j
           SET status = 'running',
               attempts = j.attempts + 1,
               lease_until = now() + make_interval(secs => ${this.config.leaseSeconds}::double precision),
               error = NULL,
               updated_at = now()
          FROM document_versions v
         WHERE j.version_id = ${versionId}::uuid
           AND v.id = j.version_id
           AND (j.status = 'queued' OR (j.status = 'running' AND j.lease_until < now()))
           AND NOT EXISTS (
                 SELECT 1 FROM document_versions earlier
                  WHERE earlier.document_id = v.document_id
                    AND earlier.version_no < v.version_no
                    AND earlier.upload_status = 'verified'
                    AND earlier.status IN ('queued', 'extracting'))
        RETURNING j.id, j.attempts`;
      if (rows.length > 0) {
        await tx.documentVersion.update({ where: { id: versionId }, data: { status: "extracting", error: null } });
        return { kind: "claimed" as const, jobId: rows[0].id, attempt: rows[0].attempts };
      }
      const queued = await tx.extractionJob.count({ where: { versionId, status: "queued" } });
      return queued > 0 ? { kind: "blocked" as const } : { kind: "unavailable" as const };
    });
  }
}
