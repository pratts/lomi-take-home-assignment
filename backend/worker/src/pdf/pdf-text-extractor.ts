export interface ParsedPdf {
  text: string;
  pageCount: number;
}

/** Turns PDF bytes into text. Nothing else: no storage, no LLM, no persistence. */
export interface PdfTextExtractor {
  extract(data: Buffer): Promise<ParsedPdf>;
}

export const PDF_TEXT_EXTRACTOR = Symbol("PDF_TEXT_EXTRACTOR");

/** The file cannot be turned into usable text (corrupt, encrypted, scanned image). */
export class PdfParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PdfParseError";
  }
}
