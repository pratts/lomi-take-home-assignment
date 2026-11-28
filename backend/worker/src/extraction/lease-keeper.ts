import { Injectable, Logger } from "@nestjs/common";
import { WorkerConfig } from "../config/worker-config";
import { PrismaService } from "../prisma/prisma.service";

/**
 * Keeps a running job's lease alive while its worker is healthy, so a slow LLM call is not
 * mistaken for a crash. A dead worker stops renewing and its lease expires.
 */
@Injectable()
export class LeaseKeeper {
  private readonly logger = new Logger(LeaseKeeper.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: WorkerConfig,
  ) {}

  /** Starts renewing; call the returned function to stop. */
  start(jobId: string): () => void {
    const every = Math.max(250, (this.config.leaseSeconds * 1000) / 3);
    const timer = setInterval(() => {
      this.prisma.extractionJob
        .updateMany({ where: { id: jobId, status: "running" }, data: { leaseUntil: new Date(Date.now() + this.config.leaseSeconds * 1000) } })
        .catch((err) => this.logger.warn(`lease renewal failed for job ${jobId}: ${err.message}`));
    }, every);
    timer.unref();
    return () => clearInterval(timer);
  }
}
