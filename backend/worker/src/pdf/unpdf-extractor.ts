import { Injectable } from "@nestjs/common";
import { extractText, getDocumentProxy } from "unpdf";
import { PdfParseError, type ParsedPdf, type PdfTextExtractor } from "./pdf-text-extractor";

@Injectable()
export class UnpdfExtractor implements PdfTextExtractor {
  async extract(data: Buffer): Promise<ParsedPdf> {
    try {
      const pdf = await getDocumentProxy(new Uint8Array(data));
      const { text, totalPages } = await extractText(pdf, { mergePages: true });
      return { text, pageCount: totalPages };
    } catch (err) {
      throw new PdfParseError(`Could not read PDF: ${(err as Error).message}`);
    }
  }
}
