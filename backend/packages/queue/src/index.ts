import { Queue } from "bullmq";
import IORedis from "ioredis";
import { EXTRACTION_QUEUE, extractionJobId, type ExtractionJobData } from "@app/contracts";

const ENQUEUE_TIMEOUT_MS = 2000;

export interface PublisherOptions {
  redisUrl: string;
  onWarn?: (message: string) => void;
}

/**
 * Publishes extraction jobs. Redis is only a notification channel: the job row in Postgres is the
 * source of truth, so a failed publish is reported (false) and left for the recovery sweeper.
 * Publishing the same version twice is a no-op (deterministic job id).
 */
export class ExtractionPublisher {
  private readonly connection: IORedis;
  private readonly queue: Queue<ExtractionJobData>;
  private readonly warn: (message: string) => void;

  constructor({ redisUrl, onWarn = () => undefined }: PublisherOptions) {
    this.warn = onWarn;
    // Fail fast instead of buffering commands forever while Redis is down.
    this.connection = new IORedis(redisUrl, { maxRetriesPerRequest: null, enableOfflineQueue: false });
    this.connection.on("error", (err) => this.warn(`redis: ${err.message}`));
    this.queue = new Queue<ExtractionJobData>(EXTRACTION_QUEUE, { connection: this.connection, defaultJobOptions: { removeOnComplete: true, removeOnFail: true } });
    this.queue.on("error", (err) => this.warn(`queue: ${err.message}`));
  }

  /** Never throws. Returns whether the job reached Redis. */
  async enqueue(versionId: string): Promise<boolean> {
    try {
      await this.ready();
      await Promise.race([
        this.queue.add("extract", { versionId }, { jobId: extractionJobId(versionId) }),
        new Promise((_, reject) => setTimeout(() => reject(new Error("enqueue timed out")), ENQUEUE_TIMEOUT_MS).unref()),
      ]);
      return true;
    } catch (err) {
      this.warn(`could not enqueue extraction for version ${versionId}: ${(err as Error).message}`);
      return false;
    }
  }

  /**
   * Publishes a job even if Redis still holds an entry with the same id, which happens when a
   * worker was killed mid-job: BullMQ keeps its dead "active" entry until the lock expires, and
   * would silently drop a plain publish as a duplicate. Removal fails while the lock is still
   * held; the queue's stalled-job check then takes over.
   */
  async replace(versionId: string): Promise<boolean> {
    try {
      const stale = await this.queue.getJob(extractionJobId(versionId));
      if (stale) await stale.remove().catch(() => undefined);
    } catch (err) {
      this.warn(`could not clear stale queue entry for version ${versionId}: ${(err as Error).message}`);
    }
    return this.enqueue(versionId);
  }

  async close(): Promise<void> {
    await this.queue.close().catch(() => undefined);
    this.connection.disconnect();
  }

  /** The first publish right after boot can race the connection handshake; wait briefly for it. */
  private async ready(): Promise<void> {
    if (this.connection.status === "ready") return;
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("redis not ready")), ENQUEUE_TIMEOUT_MS);
      timer.unref();
      this.connection.once("ready", () => {
        clearTimeout(timer);
        resolve();
      });
    });
  }
}
