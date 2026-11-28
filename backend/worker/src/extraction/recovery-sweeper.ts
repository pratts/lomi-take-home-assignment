import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { WorkerConfig } from "../config/worker-config";
import { PrismaService } from "../prisma/prisma.service";
import { WorkerPublisher } from "../queue/extraction-publisher.service";

export interface SweepReport {
  /** Running jobs whose lease expired and were put back in the queue. */
  requeued: number;
  /** Running jobs that expired too many times and were marked failed (visible, retryable). */
  failed: number;
  /** Queued jobs (re)published to Redis. */
  published: number;
}

const BATCH = 200;

/**
 * Makes Postgres the authority over Redis. It heals the two ways the pair can disagree:
 *  1. A worker died mid-extraction: its job is `running` with an expired lease.
 *  2. Redis lost the message (FLUSHALL, restart without persistence, failed publish): the job is
 *     `queued` in Postgres but nobody will ever be told.
 * Safe to run on every worker at once: every step is a conditional update or an idempotent publish.
 */
@Injectable()
export class RecoverySweeper implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(RecoverySweeper.name);
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(
    private readonly prisma: PrismaService,
    private readonly publisher: WorkerPublisher,
    private readonly config: WorkerConfig,
  ) {}

  onModuleInit(): void {
    if (this.config.sweepIntervalMs <= 0) return;
    void this.safeSweep(); // on boot: pick up everything that was in flight when the last process died
    this.timer = setInterval(() => void this.safeSweep(), this.config.sweepIntervalMs);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  async sweep(): Promise<SweepReport> {
    const { requeued, failed, requeuedVersionIds } = await this.resetExpired();
    // These jobs belonged to a dead worker, so a leftover queue entry for them is stale.
    let published = 0;
    for (const id of requeuedVersionIds) if (await this.publisher.replace(id)) published++;
    published += await this.republishQueued(new Set(requeuedVersionIds));
    if (requeued || failed || published) this.logger.log(`sweep: requeued ${requeued}, failed ${failed}, published ${published}`);
    return { requeued, failed, published };
  }

  private async safeSweep(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.sweep();
    } catch (err) {
      this.logger.error(`sweep failed: ${(err as Error).message}`);
    } finally {
      this.running = false;
    }
  }

  private async resetExpired(): Promise<{ requeued: number; failed: number; requeuedVersionIds: string[] }> {
    const expired = await this.prisma.extractionJob.findMany({
      where: { status: "running", leaseUntil: { lt: new Date() } },
      select: { id: true, versionId: true, attempts: true },
      take: BATCH,
    });
    const requeuedVersionIds: string[] = [];
    let failed = 0;
    for (const job of expired) {
      const giveUp = job.attempts >= this.config.maxAttempts;
      const message = `Extraction did not finish: the worker stopped responding (${job.attempts} attempt${job.attempts === 1 ? "" : "s"})`;
      const outcome = await this.prisma.$transaction(async (tx) => {
        // Conditional on the lease still being expired: a worker that renewed in the meantime keeps its job.
        const moved = await tx.extractionJob.updateMany({
          where: { id: job.id, status: "running", leaseUntil: { lt: new Date() } },
          data: giveUp ? { status: "failed", leaseUntil: null, error: message } : { status: "queued", leaseUntil: null },
        });
        if (moved.count === 0) return "skipped" as const;
        await tx.documentVersion.updateMany({
          where: { id: job.versionId, status: "extracting" },
          data: giveUp ? { status: "failed", error: message } : { status: "queued" },
        });
        return giveUp ? ("failed" as const) : ("requeued" as const);
      });
      if (outcome === "failed") failed++;
      if (outcome === "requeued") requeuedVersionIds.push(job.versionId);
    }
    return { requeued: requeuedVersionIds.length, failed, requeuedVersionIds };
  }

  private async republishQueued(alreadyPublished: Set<string>): Promise<number> {
    const cutoff = new Date(Date.now() - this.config.requeueGraceSeconds * 1000);
    const queued = await this.prisma.extractionJob.findMany({
      where: { status: "queued", updatedAt: { lt: cutoff }, version: { uploadStatus: "verified" } },
      select: { versionId: true },
      orderBy: { updatedAt: "asc" },
      take: BATCH,
    });
    let published = 0;
    for (const job of queued) {
      if (alreadyPublished.has(job.versionId)) continue;
      if (await this.publisher.enqueue(job.versionId)) published++;
    }
    return published;
  }
}
