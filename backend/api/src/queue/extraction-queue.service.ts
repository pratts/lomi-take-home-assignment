import { Injectable, Logger, OnModuleDestroy } from "@nestjs/common";
import { ExtractionPublisher } from "@app/queue";
import { RuntimeConfig } from "../config/runtime-config";

/** Nest wrapper around the shared publisher. Never throws; see ExtractionPublisher. */
@Injectable()
export class ExtractionQueue implements OnModuleDestroy {
  private readonly logger = new Logger(ExtractionQueue.name);
  private readonly publisher: ExtractionPublisher;

  constructor(config: RuntimeConfig) {
    this.publisher = new ExtractionPublisher({ redisUrl: config.redisUrl, onWarn: (m) => this.logger.warn(m) });
  }

  enqueue(versionId: string): Promise<boolean> {
    return this.publisher.enqueue(versionId);
  }

  onModuleDestroy(): Promise<void> {
    return this.publisher.close();
  }
}
