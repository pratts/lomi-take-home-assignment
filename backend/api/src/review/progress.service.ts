import { Injectable } from "@nestjs/common";
import type { Progress } from "@app/contracts";
import { PrismaService } from "../prisma/prisma.service";

interface Row {
  version_id: string;
  total: number;
  approved: number;
  corrected: number;
  carried_over: number;
}

export const emptyProgress = (versionId: string, versionNo: number): Progress => ({ versionId, versionNo, total: 0, pending: 0, approved: 0, corrected: 0, carriedOver: 0 });

/** Counts by each value's *latest* review, for any number of versions in one query. */
@Injectable()
export class ProgressService {
  constructor(private readonly prisma: PrismaService) {}

  async forVersions(versions: Array<{ id: string; versionNo: number }>): Promise<Map<string, Progress>> {
    const result = new Map(versions.map((v) => [v.id, emptyProgress(v.id, v.versionNo)]));
    if (versions.length === 0) return result;
    const ids = versions.map((v) => v.id);
    const rows = await this.prisma.$queryRaw<Row[]>`
      SELECT ev.version_id,
             count(*)::int AS total,
             count(*) FILTER (WHERE lr.action = 'approved')::int AS approved,
             count(*) FILTER (WHERE lr.action = 'corrected')::int AS corrected,
             count(*) FILTER (WHERE lr.action = 'carried_over')::int AS carried_over
        FROM extracted_values ev
        LEFT JOIN LATERAL (
              SELECT r.action FROM reviews r
               WHERE r.value_id = ev.id
               ORDER BY r.created_at DESC, r.id DESC
               LIMIT 1) lr ON true
       WHERE ev.version_id = ANY(${ids}::uuid[])
       GROUP BY ev.version_id`;
    for (const r of rows) {
      const base = result.get(r.version_id)!;
      result.set(r.version_id, { ...base, total: r.total, approved: r.approved, corrected: r.corrected, carriedOver: r.carried_over, pending: r.total - r.approved - r.corrected - r.carried_over });
    }
    return result;
  }

  async forVersion(version: { id: string; versionNo: number }): Promise<Progress> {
    return (await this.forVersions([version])).get(version.id)!;
  }
}
