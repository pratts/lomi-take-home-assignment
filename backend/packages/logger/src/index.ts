import { mkdirSync } from "node:fs";
import { join } from "node:path";
import pino, { type Logger } from "pino";

export interface LoggerOptions {
  service: string;
  logDir?: string;
  level?: string;
}

/** Creates a logger that writes JSON to stdout and to <logDir>/<service>.log. */
export function createLogger({ service, logDir = process.env.LOG_DIR ?? "./data/logs", level = process.env.LOG_LEVEL ?? "info" }: LoggerOptions): Logger {
  mkdirSync(logDir, { recursive: true });
  const streams = [
    { stream: process.stdout },
    { stream: pino.destination({ dest: join(logDir, `${service}.log`), sync: false, mkdir: true }) },
  ];
  return pino({ level, base: { service } }, pino.multistream(streams));
}
