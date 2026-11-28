import { Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import { ExtractionPublisher } from "@app/queue";
import { WorkerConfig } from "../config/worker-config";

/** Lets the worker publish jobs too (next version of a document, recovered jobs). */
@Injectable()
export class WorkerPublisher implements OnModuleDestroy {
  private readonly logger = new Logger(WorkerPublisher.name);
  private readonly publisher: ExtractionPublisher;

  constructor(config: WorkerConfig) {
    this.publisher = new ExtractionPublisher({ redisUrl: config.redisUrl, onWarn: (m) => this.logger.warn(m) });
  }

  enqueue(versionId: string): Promise<boolean> {
    return this.publisher.enqueue(versionId);
  }

  /** Like enqueue, but clears a dead worker's leftover queue entry first. */
  replace(versionId: string): Promise<boolean> {
    return this.publisher.replace(versionId);
  }

  onModuleDestroy(): Promise<void> {
    return this.publisher.close();
  }
}
