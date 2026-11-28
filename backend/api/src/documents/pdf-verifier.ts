import { createHash } from "node:crypto";
import { UnprocessableEntityException } from "@nestjs/common";

export interface PdfVerification {
  sizeBytes: number;
  sha256: string;
}

/** Pure byte-level checks on an uploaded file. It does not read, store or parse the PDF. */
export function verifyPdf(data: Buffer, opts: { maxBytes: number; declaredSize?: number }): PdfVerification {
  if (data.length === 0) throw new UnprocessableEntityException("File is empty");
  if (data.length > opts.maxBytes) throw new UnprocessableEntityException(`File exceeds the ${opts.maxBytes} byte limit`);
  if (opts.declaredSize !== undefined && data.length !== opts.declaredSize) {
    throw new UnprocessableEntityException(`File size ${data.length} does not match declared size ${opts.declaredSize}`);
  }
  if (data.subarray(0, 5).toString("latin1") !== "%PDF-") throw new UnprocessableEntityException("File is not a PDF");
  if (!data.subarray(-1024).toString("latin1").includes("%%EOF")) throw new UnprocessableEntityException("PDF is truncated (no %%EOF marker)");
  return { sizeBytes: data.length, sha256: createHash("sha256").update(data).digest("hex") };
}
