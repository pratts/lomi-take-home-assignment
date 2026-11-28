import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import { Worker } from "bullmq";
import IORedis from "ioredis";
import { EXTRACTION_QUEUE, type ExtractionJobData } from "@app/contracts";
import { WorkerConfig } from "../config/worker-config";
import { ExtractionOrchestrator } from "../extraction/extraction-orchestrator";

/** Pulls jobs from the queue and hands them to the orchestrator. The queue only says "look at this version". */
@Injectable()
export class ExtractionWorkerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(ExtractionWorkerService.name);
  private connection?: IORedis;
  private worker?: Worker<ExtractionJobData>;

  constructor(
    private readonly config: WorkerConfig,
    private readonly orchestrator: ExtractionOrchestrator,
  ) {}

  onModuleInit(): void {
    this.connection = new IORedis(this.config.redisUrl, { maxRetriesPerRequest: null });
    this.connection.on("error", (err) => this.logger.warn(`redis: ${err.message}`));
    this.worker = new Worker<ExtractionJobData>(EXTRACTION_QUEUE, async (job) => void (await this.orchestrator.run(job.data.versionId)), {
      connection: this.connection,
      concurrency: this.config.concurrency,
      lockDuration: this.config.queueLockDurationMs,
      stalledInterval: this.config.queueStalledIntervalMs,
      maxStalledCount: 5,
    });
    this.worker.on("error", (err) => this.logger.warn(`worker: ${err.message}`));
    this.worker.on("failed", (job, err) => this.logger.error(`job ${job?.id} crashed: ${err.message}`));
    this.logger.log(`consuming "${EXTRACTION_QUEUE}" (concurrency ${this.config.concurrency})`);
  }

  /** Graceful: waits for in-flight extractions to finish. */
  async onModuleDestroy(): Promise<void> {
    await this.worker?.close();
    this.connection?.disconnect();
  }
}
