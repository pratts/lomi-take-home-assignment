import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from "@nestjs/common";
import type { StorageAdapter } from "@app/storage";
import { RuntimeConfig } from "../config/runtime-config";
import { PrismaService } from "../prisma/prisma.service";
import { STORAGE } from "../storage/storage.tokens";
import { VersionRegistry } from "./version-registry.service";

/** Rejects uploads whose URL expired without the client completing them, and removes stray objects. */
@Injectable()
export class UploadExpirySweeper implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(UploadExpirySweeper.name);
  private timer?: NodeJS.Timeout;

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: VersionRegistry,
    private readonly config: RuntimeConfig,
    @Inject(STORAGE) private readonly storage: StorageAdapter,
  ) {}

  onModuleInit(): void {
    if (this.config.uploadSweepIntervalMs <= 0) return;
    this.timer = setInterval(() => void this.sweep().catch((e) => this.logger.error(`sweep failed: ${e.message}`)), this.config.uploadSweepIntervalMs);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** Returns how many versions were rejected. */
  async sweep(now: Date = new Date()): Promise<number> {
    const stale = await this.prisma.documentVersion.findMany({
      where: { uploadStatus: "awaiting_upload", uploadExpiresAt: { lt: now } },
      select: { id: true, fileKey: true },
      take: 100,
    });
    let rejected = 0;
    for (const v of stale) {
      if (await this.registry.reject(v.id, "Upload expired before completion")) {
        rejected++;
        await this.storage.delete(v.fileKey).catch(() => undefined);
      }
    }
    if (rejected) this.logger.log(`rejected ${rejected} expired upload(s)`);
    return rejected;
  }
}
