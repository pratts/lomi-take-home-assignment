import { Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import { Queue } from "bullmq";
import IORedis from "ioredis";
import { EXTRACTION_QUEUE, extractionJobId, type ExtractionJobData } from "@app/contracts";
import { RuntimeConfig } from "../config/runtime-config";

const ENQUEUE_TIMEOUT_MS = 2000;

/**
 * Publishes extraction jobs. Redis is only a notification channel: the job row in Postgres
 * is the source of truth, so a failed enqueue is logged and left for the recovery sweeper.
 */
@Injectable()
export class ExtractionQueue implements OnModuleDestroy {
  private readonly logger = new Logger(ExtractionQueue.name);
  private readonly connection: IORedis;
  private readonly queue: Queue<ExtractionJobData>;

  constructor(config: RuntimeConfig) {
    // Fail fast instead of buffering commands forever when Redis is down.
    this.connection = new IORedis(config.redisUrl, { maxRetriesPerRequest: null, enableOfflineQueue: false });
    this.connection.on("error", (err) => this.logger.warn(`redis: ${err.message}`));
    this.queue = new Queue<ExtractionJobData>(EXTRACTION_QUEUE, {
      connection: this.connection,
      defaultJobOptions: { removeOnComplete: true, removeOnFail: true },
    });
    this.queue.on("error", (err) => this.logger.warn(`queue: ${err.message}`));
  }

  /** Returns false (never throws) when the job could not be published. */
  async enqueue(versionId: string): Promise<boolean> {
    try {
      await Promise.race([
        this.queue.add("extract", { versionId }, { jobId: extractionJobId(versionId) }),
        new Promise((_, reject) => setTimeout(() => reject(new Error("enqueue timed out")), ENQUEUE_TIMEOUT_MS).unref()),
      ]);
      return true;
    } catch (err) {
      this.logger.warn(`could not enqueue extraction for version ${versionId}: ${(err as Error).message}`);
      return false;
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.queue.close().catch(() => undefined);
    this.connection.disconnect();
  }
}
