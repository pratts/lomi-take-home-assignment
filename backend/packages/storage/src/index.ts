import { S3Client } from "@aws-sdk/client-s3";
import { loadStorageConfig, type StorageConfig } from "./config";
import { LocalStorageAdapter } from "./local-storage.adapter";
import { S3StorageAdapter } from "./s3-storage.adapter";
import type { StorageAdapter } from "./storage-adapter";

export * from "./storage-adapter";
export * from "./config";
export { LocalStorageAdapter } from "./local-storage.adapter";
export { S3StorageAdapter } from "./s3-storage.adapter";

/** Picks the driver from STORAGE_DRIVER. */
export function createStorage(config: StorageConfig = loadStorageConfig()): StorageAdapter {
  if (config.driver === "local") {
    return new LocalStorageAdapter({ baseDir: config.localDir, signingSecret: config.signingSecret, publicBaseUrl: config.publicBaseUrl });
  }
  const client = new S3Client({
    region: config.region,
    endpoint: config.endpoint,
    forcePathStyle: config.forcePathStyle,
    credentials: config.accessKeyId && config.secretAccessKey ? { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey } : undefined,
  });
  return new S3StorageAdapter({ bucket: config.bucket, client });
}
