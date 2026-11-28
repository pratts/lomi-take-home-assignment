import { Injectable } from "@nestjs/common";
import { PrismaService } from "../prisma/prisma.service";
import { WorkerConfig } from "../config/worker-config";

export interface Claim {
  jobId: string;
  attempt: number;
}

/**
 * Decides who may run a job. The claim is one atomic UPDATE, so of any number of workers
 * (or duplicate queue deliveries) racing for the same version exactly one wins.
 * A job is claimable when it is queued, or running with an expired lease (crashed worker).
 */
@Injectable()
export class JobClaimer {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: WorkerConfig,
  ) {}

  async claim(versionId: string): Promise<Claim | null> {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<Array<{ id: string; attempts: number }>>`
        UPDATE extraction_jobs
           SET status = 'running',
               attempts = attempts + 1,
               lease_until = now() + make_interval(secs => ${this.config.leaseSeconds}::double precision),
               error = NULL,
               updated_at = now()
         WHERE version_id = ${versionId}::uuid
           AND (status = 'queued' OR (status = 'running' AND lease_until < now()))
        RETURNING id, attempts`;
      if (rows.length === 0) return null;
      await tx.documentVersion.update({ where: { id: versionId }, data: { status: "extracting", error: null } });
      return { jobId: rows[0].id, attempt: rows[0].attempts };
    });
  }
}
