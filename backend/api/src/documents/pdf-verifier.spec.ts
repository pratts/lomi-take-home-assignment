import { UnprocessableEntityException } from "@nestjs/common";
import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { verifyPdf } from "./pdf-verifier";

const pdf = (body = "x") => Buffer.from(`%PDF-1.4\n${body}\n%%EOF\n`);
const opts = { maxBytes: 1000 };

describe("verifyPdf", () => {
  it("accepts a PDF and returns its size and sha256", () => {
    const data = pdf();
    expect(verifyPdf(data, opts)).toEqual({ sizeBytes: data.length, sha256: createHash("sha256").update(data).digest("hex") });
  });
  it("accepts when the declared size matches", () => expect(verifyPdf(pdf(), { ...opts, declaredSize: pdf().length }).sizeBytes).toBe(pdf().length));
  it.each([
    ["empty file", Buffer.alloc(0), /empty/],
    ["non-PDF bytes", Buffer.from("MZ not a pdf %%EOF"), /not a PDF/],
    ["a PDF header without %%EOF (truncated)", Buffer.from("%PDF-1.4\nbody only"), /truncated/],
    ["oversize file", pdf("x".repeat(2000)), /exceeds/],
  ])("rejects %s", (_n, data, msg) => {
    expect(() => verifyPdf(data, opts)).toThrow(UnprocessableEntityException);
    expect(() => verifyPdf(data, opts)).toThrow(msg);
  });
  it("rejects a size that differs from the declared size", () => {
    expect(() => verifyPdf(pdf(), { ...opts, declaredSize: 5 })).toThrow(/does not match declared size/);
  });
});
