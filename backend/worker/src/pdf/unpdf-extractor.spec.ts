import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { PdfParseError } from "./pdf-text-extractor";
import { UnpdfExtractor } from "./unpdf-extractor";

const fixture = (name: string) => readFileSync(join(resolve(__dirname, "../../../../fixtures/documents"), name));
const extractor = new UnpdfExtractor();

describe("UnpdfExtractor (real fixture PDFs)", () => {
  it("extracts invoice text", async () => {
    const { text, pageCount } = await extractor.extract(fixture("invoice-001.pdf"));
    expect(pageCount).toBe(1);
    expect(text).toContain("Invoice Number: INV-2025-0847");
    expect(text).toContain("Total Due: $5,230.29");
  });
  it("extracts the revised invoice with its changed values", async () => {
    const { text } = await extractor.extract(fixture("invoice-001.v2.pdf"));
    expect(text).toContain("Due Date: 2025-11-13");
    expect(text).toContain("Total Due: $6,126.45");
  });
  it("extracts lease and market report text", async () => {
    expect((await extractor.extract(fixture("lease-excerpt-001.pdf"))).text).toContain("Dana Okafor");
    expect((await extractor.extract(fixture("market-report-excerpt-001.pdf"))).text).toContain("vacancy rate declined to 4.2%");
  });
  it("throws PdfParseError for bytes that are not a PDF", async () => {
    await expect(extractor.extract(Buffer.from("definitely not a pdf"))).rejects.toThrow(PdfParseError);
  });
});
