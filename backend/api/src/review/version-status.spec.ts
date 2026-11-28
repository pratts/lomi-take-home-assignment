import { describe, expect, it } from "vitest";
import { deriveStatus } from "./version-status";

describe("deriveStatus", () => {
  it.each([
    ["awaiting_upload", "queued", "awaiting_upload"],
    ["uploaded", "queued", "awaiting_upload"],
    ["rejected", "queued", "rejected"],
    ["rejected", "extracted", "rejected"],
    ["verified", "queued", "queued"],
    ["verified", "extracting", "extracting"],
    ["verified", "extracted", "extracted"],
    ["verified", "failed", "failed"],
  ] as const)("upload %s + extraction %s -> %s", (uploadStatus, status, expected) => {
    expect(deriveStatus({ uploadStatus, status })).toBe(expected);
  });
});
