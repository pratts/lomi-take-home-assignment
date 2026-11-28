import { assertSafeKey } from "@app/storage";
import { describe, expect, it } from "vitest";
import { buildVersionKey } from "./storage-key";

describe("buildVersionKey", () => {
  it("is namespaced by document and version, safe for storage, and unique per call", () => {
    const a = buildVersionKey("doc-invoice-001", 2);
    expect(a).toMatch(/^documents\/doc-invoice-001\/v2-[0-9a-f-]{36}\.pdf$/);
    expect(() => assertSafeKey(a)).not.toThrow();
    expect(buildVersionKey("doc-invoice-001", 2)).not.toBe(a);
  });
});
