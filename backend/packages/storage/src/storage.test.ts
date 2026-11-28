import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { S3Client } from "@aws-sdk/client-s3";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createStorage, loadStorageConfig, LocalStorageAdapter, S3StorageAdapter, type StorageAdapter } from "./index";

const secret = "s".repeat(40);
const makeLocal = () => new LocalStorageAdapter({ baseDir: mkdtempSync(join(tmpdir(), "store-")), signingSecret: secret, publicBaseUrl: "http://api.test" });

describe("LocalStorageAdapter", () => {
  let store: LocalStorageAdapter;
  beforeEach(() => { store = makeLocal(); });

  it("puts, heads, reads and deletes an object", async () => {
    await store.put("documents/d1/v1.pdf", Buffer.from("hello"));
    expect(await store.head("documents/d1/v1.pdf")).toEqual({ sizeBytes: 5 });
    expect((await store.read("documents/d1/v1.pdf")).toString()).toBe("hello");
    await store.delete("documents/d1/v1.pdf");
    expect(await store.head("documents/d1/v1.pdf")).toBeNull();
  });

  it("returns null for a missing object and delete is idempotent", async () => {
    expect(await store.head("nope/x.pdf")).toBeNull();
    await expect(store.delete("nope/x.pdf")).resolves.toBeUndefined();
  });

  it.each(["../escape.pdf", "a/../../b.pdf", "/abs.pdf", "a//b.pdf", "a/./b.pdf", "a b.pdf", ""])("rejects unsafe key %j", async (key) => {
    await expect(store.put(key, Buffer.from("x"))).rejects.toThrow(/Unsafe storage key/);
  });

  describe("signed upload targets", () => {
    const parse = (url: string) => {
      const u = new URL(url);
      return { key: u.pathname.replace("/storage/upload/", ""), exp: Number(u.searchParams.get("exp")), size: Number(u.searchParams.get("size")), sig: u.searchParams.get("sig")! };
    };

    it("creates a PUT target that verifies for exactly its key and size", async () => {
      const t = await store.createUploadTarget({ key: "documents/d1/v1.pdf", sizeBytes: 100, ttlSeconds: 60 });
      expect(t.method).toBe("PUT");
      expect(t.url.startsWith("http://api.test/storage/upload/documents/d1/v1.pdf?")).toBe(true);
      const p = parse(t.url);
      expect(store.verifyUpload(p.key, p.exp, p.size, p.sig)).toBe(true);
    });

    it("rejects a changed key, size, expiry or signature", async () => {
      const p = parse((await store.createUploadTarget({ key: "documents/d1/v1.pdf", sizeBytes: 100, ttlSeconds: 60 })).url);
      expect(store.verifyUpload("documents/d2/v1.pdf", p.exp, p.size, p.sig)).toBe(false);
      expect(store.verifyUpload(p.key, p.exp, p.size + 1, p.sig)).toBe(false);
      expect(store.verifyUpload(p.key, p.exp + 100, p.size, p.sig)).toBe(false);
      expect(store.verifyUpload(p.key, p.exp, p.size, "00".repeat(32))).toBe(false);
      expect(store.verifyUpload(p.key, p.exp, p.size, "zz")).toBe(false);
    });

    it("rejects an expired signature", async () => {
      vi.useFakeTimers();
      try {
        const p = parse((await store.createUploadTarget({ key: "documents/d1/v1.pdf", sizeBytes: 1, ttlSeconds: 10 })).url);
        vi.advanceTimersByTime(11_000);
        expect(store.verifyUpload(p.key, p.exp, p.size, p.sig)).toBe(false);
      } finally { vi.useRealTimers(); }
    });

    it("rejects a signature made with another secret", async () => {
      const other = new LocalStorageAdapter({ baseDir: tmpdir(), signingSecret: "o".repeat(40), publicBaseUrl: "http://api.test" });
      const p = parse((await other.createUploadTarget({ key: "documents/d1/v1.pdf", sizeBytes: 1, ttlSeconds: 60 })).url);
      expect(store.verifyUpload(p.key, p.exp, p.size, p.sig)).toBe(false);
    });
  });
});

describe("S3StorageAdapter", () => {
  const client = new S3Client({ region: "us-east-1", endpoint: "https://s3.test", forcePathStyle: true, credentials: { accessKeyId: "AKIATEST", secretAccessKey: "secret" } });
  const s3 = new S3StorageAdapter({ bucket: "docs", client });

  it("creates a presigned PUT that signs content-length", async () => {
    const t = await s3.createUploadTarget({ key: "documents/d1/v1.pdf", sizeBytes: 1234, ttlSeconds: 300 });
    const u = new URL(t.url);
    expect(t.method).toBe("PUT");
    expect(u.pathname).toBe("/docs/documents/d1/v1.pdf");
    expect(u.searchParams.get("X-Amz-Expires")).toBe("300");
    expect(u.searchParams.get("X-Amz-SignedHeaders")).toContain("content-length");
    expect(u.searchParams.get("X-Amz-Signature")).toBeTruthy();
  });

  it("maps a 404 on head to null", async () => {
    const send = vi.spyOn(client, "send").mockRejectedValueOnce(Object.assign(new Error("nf"), { name: "NotFound", $metadata: { httpStatusCode: 404 } }));
    await expect(s3.head("documents/d1/v1.pdf")).resolves.toBeNull();
    send.mockRestore();
  });

  it("rejects unsafe keys", async () => {
    await expect(s3.put("../x", Buffer.from("x"))).rejects.toThrow(/Unsafe storage key/);
  });
});

describe("createStorage / loadStorageConfig", () => {
  it("selects the local driver and requires a signing secret", () => {
    expect(() => loadStorageConfig({ STORAGE_DRIVER: "local" } as NodeJS.ProcessEnv)).toThrow(/STORAGE_SIGNING_SECRET/);
    const s: StorageAdapter = createStorage(loadStorageConfig({ STORAGE_SIGNING_SECRET: secret } as NodeJS.ProcessEnv));
    expect(s).toBeInstanceOf(LocalStorageAdapter);
  });
  it("treats empty S3 settings (as docker compose passes them) as unset", () => {
    const c = loadStorageConfig({ STORAGE_DRIVER: "s3", S3_BUCKET: "b", S3_ENDPOINT: "", S3_ACCESS_KEY_ID: "", S3_SECRET_ACCESS_KEY: "" } as NodeJS.ProcessEnv);
    expect(c).toMatchObject({ driver: "s3", endpoint: undefined, accessKeyId: undefined, secretAccessKey: undefined });
  });
  it("selects the s3 driver and requires a bucket", () => {
    expect(() => loadStorageConfig({ STORAGE_DRIVER: "s3" } as NodeJS.ProcessEnv)).toThrow(/S3_BUCKET/);
    expect(createStorage(loadStorageConfig({ STORAGE_DRIVER: "s3", S3_BUCKET: "b" } as NodeJS.ProcessEnv))).toBeInstanceOf(S3StorageAdapter);
  });
});
