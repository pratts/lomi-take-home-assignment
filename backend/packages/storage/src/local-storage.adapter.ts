import { createHmac, randomUUID, timingSafeEqual } from "node:crypto";
import { mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, resolve, sep } from "node:path";
import { assertSafeKey, type StorageAdapter, type StoredObjectInfo, type UploadTarget, type UploadTargetRequest } from "./storage-adapter";

export interface LocalStorageOptions {
  baseDir: string;
  signingSecret: string;
  publicBaseUrl: string;
}

/**
 * Filesystem driver. Its "signed URL" mimics an S3 presigned PUT: the API serves
 * PUT /storage/upload/<key>?exp&size&sig and accepts it only when the HMAC matches.
 */
export class LocalStorageAdapter implements StorageAdapter {
  private readonly baseDir: string;

  constructor(private readonly opts: LocalStorageOptions) {
    this.baseDir = resolve(opts.baseDir);
  }

  async createUploadTarget({ key, sizeBytes, ttlSeconds }: UploadTargetRequest): Promise<UploadTarget> {
    assertSafeKey(key);
    const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
    const sig = this.sign(key, exp, sizeBytes);
    const url = `${this.opts.publicBaseUrl}/storage/upload/${key}?exp=${exp}&size=${sizeBytes}&sig=${sig}`;
    return { url, method: "PUT", headers: { "Content-Type": "application/pdf" }, expiresAt: new Date(exp * 1000) };
  }

  /** True only for an unexpired signature issued by createUploadTarget for exactly this key and size. */
  verifyUpload(key: string, exp: number, sizeBytes: number, sig: string): boolean {
    if (!Number.isFinite(exp) || exp * 1000 < Date.now()) return false;
    const expected = Buffer.from(this.sign(key, exp, sizeBytes), "hex");
    const given = Buffer.from(sig, "hex");
    return given.length === expected.length && timingSafeEqual(given, expected);
  }

  async put(key: string, data: Buffer): Promise<void> {
    const path = this.pathFor(key);
    await mkdir(dirname(path), { recursive: true });
    const tmp = `${path}.${randomUUID()}.tmp`;
    await writeFile(tmp, data);
    await rename(tmp, path); // atomic: readers never see a half-written object
  }

  async head(key: string): Promise<StoredObjectInfo | null> {
    try {
      return { sizeBytes: (await stat(this.pathFor(key))).size };
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw err;
    }
  }

  read(key: string): Promise<Buffer> {
    return readFile(this.pathFor(key));
  }

  async delete(key: string): Promise<void> {
    await rm(this.pathFor(key), { force: true });
  }

  private sign(key: string, exp: number, sizeBytes: number): string {
    return createHmac("sha256", this.opts.signingSecret).update(`${key}\n${exp}\n${sizeBytes}`).digest("hex");
  }

  private pathFor(key: string): string {
    assertSafeKey(key);
    const path = resolve(this.baseDir, key);
    if (!path.startsWith(this.baseDir + sep)) throw new Error(`Key escapes storage dir: ${key}`);
    return path;
  }
}
