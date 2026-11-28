import { z } from "zod";

const schema = z.object({
  STORAGE_DRIVER: z.enum(["local", "s3"]).default("local"),
  STORAGE_LOCAL_DIR: z.string().default("./data/uploads"),
  STORAGE_SIGNING_SECRET: z.string().optional(),
  // Base URL the *browser* uses to reach this API (including any proxy prefix, e.g. http://localhost:8080/api).
  STORAGE_PUBLIC_BASE_URL: z.string().default("http://localhost:3000"),
  S3_BUCKET: z.string().optional(),
  S3_REGION: z.string().default("us-east-1"),
  S3_ENDPOINT: z.string().optional(),
  S3_FORCE_PATH_STYLE: z.enum(["true", "false"]).default("false"),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
});

export type StorageConfig =
  | { driver: "local"; localDir: string; signingSecret: string; publicBaseUrl: string }
  | { driver: "s3"; bucket: string; region: string; endpoint?: string; forcePathStyle: boolean; accessKeyId?: string; secretAccessKey?: string };

export function loadStorageConfig(env: NodeJS.ProcessEnv = process.env): StorageConfig {
  const e = schema.parse(env);
  if (e.STORAGE_DRIVER === "s3") {
    if (!e.S3_BUCKET) throw new Error("S3_BUCKET is required when STORAGE_DRIVER=s3");
    return {
      driver: "s3",
      bucket: e.S3_BUCKET,
      region: e.S3_REGION,
      endpoint: e.S3_ENDPOINT || undefined,
      forcePathStyle: e.S3_FORCE_PATH_STYLE === "true",
      accessKeyId: e.S3_ACCESS_KEY_ID || undefined,
      secretAccessKey: e.S3_SECRET_ACCESS_KEY || undefined,
    };
  }
  if (!e.STORAGE_SIGNING_SECRET || e.STORAGE_SIGNING_SECRET.length < 32) {
    throw new Error("STORAGE_SIGNING_SECRET (min 32 chars) is required when STORAGE_DRIVER=local");
  }
  return {
    driver: "local",
    localDir: e.STORAGE_LOCAL_DIR,
    signingSecret: e.STORAGE_SIGNING_SECRET,
    publicBaseUrl: e.STORAGE_PUBLIC_BASE_URL.replace(/\/$/, ""),
  };
}
