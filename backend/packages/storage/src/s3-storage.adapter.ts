import { DeleteObjectCommand, GetObjectCommand, HeadObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { assertSafeKey, type StorageAdapter, type StoredObjectInfo, type UploadTarget, type UploadTargetRequest } from "./storage-adapter";

export interface S3StorageOptions {
  bucket: string;
  client: S3Client;
}

/** S3 / S3-compatible (R2, MinIO) driver. Uploads go straight from the browser to the bucket. */
export class S3StorageAdapter implements StorageAdapter {
  constructor(private readonly opts: S3StorageOptions) {}

  async createUploadTarget({ key, sizeBytes, ttlSeconds }: UploadTargetRequest): Promise<UploadTarget> {
    assertSafeKey(key);
    const command = new PutObjectCommand({ Bucket: this.opts.bucket, Key: key, ContentLength: sizeBytes, ContentType: "application/pdf" });
    // Signing content-length means S3 rejects a body whose size differs from what was declared.
    const url = await getSignedUrl(this.opts.client, command, {
      expiresIn: ttlSeconds,
      signableHeaders: new Set(["content-type", "content-length"]),
    });
    return { url, method: "PUT", headers: { "Content-Type": "application/pdf" }, expiresAt: new Date(Date.now() + ttlSeconds * 1000) };
  }

  async put(key: string, data: Buffer): Promise<void> {
    assertSafeKey(key);
    await this.opts.client.send(new PutObjectCommand({ Bucket: this.opts.bucket, Key: key, Body: data, ContentType: "application/pdf" }));
  }

  async head(key: string): Promise<StoredObjectInfo | null> {
    assertSafeKey(key);
    try {
      const out = await this.opts.client.send(new HeadObjectCommand({ Bucket: this.opts.bucket, Key: key }));
      return { sizeBytes: out.ContentLength ?? 0 };
    } catch (err) {
      const e = err as { name?: string; $metadata?: { httpStatusCode?: number } };
      if (e.$metadata?.httpStatusCode === 404 || e.name === "NotFound") return null;
      throw err;
    }
  }

  async read(key: string): Promise<Buffer> {
    assertSafeKey(key);
    const out = await this.opts.client.send(new GetObjectCommand({ Bucket: this.opts.bucket, Key: key }));
    return Buffer.from(await out.Body!.transformToByteArray());
  }

  async delete(key: string): Promise<void> {
    assertSafeKey(key);
    await this.opts.client.send(new DeleteObjectCommand({ Bucket: this.opts.bucket, Key: key }));
  }
}
