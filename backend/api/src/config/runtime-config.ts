import { z } from "zod";

const DEFAULT_MAX_UPLOAD_BYTES = 10 * 1024 * 1024;

/** Read at import time because decorators (multer limits) are evaluated before DI exists. */
export const MAX_UPLOAD_BYTES = Number(process.env.MAX_UPLOAD_BYTES ?? DEFAULT_MAX_UPLOAD_BYTES);

const schema = z.object({
  REDIS_URL: z.string().default("redis://localhost:6379"),
  MAX_UPLOAD_BYTES: z.coerce.number().int().positive().default(DEFAULT_MAX_UPLOAD_BYTES),
  UPLOAD_URL_TTL_SECONDS: z.coerce.number().int().positive().default(900),
  UPLOAD_SWEEP_INTERVAL_MS: z.coerce.number().int().nonnegative().default(60_000),
  FIXTURES_DIR: z.string().default("./fixtures"),
});

export class RuntimeConfig {
  readonly redisUrl: string;
  readonly maxUploadBytes: number;
  readonly uploadUrlTtlSeconds: number;
  /** 0 disables the abandoned-upload sweeper. */
  readonly uploadSweepIntervalMs: number;
  readonly fixturesDir: string;

  constructor(env: NodeJS.ProcessEnv = process.env) {
    const e = schema.parse(env);
    this.redisUrl = e.REDIS_URL;
    this.maxUploadBytes = e.MAX_UPLOAD_BYTES;
    this.uploadUrlTtlSeconds = e.UPLOAD_URL_TTL_SECONDS;
    this.uploadSweepIntervalMs = e.UPLOAD_SWEEP_INTERVAL_MS;
    this.fixturesDir = e.FIXTURES_DIR;
  }
}
