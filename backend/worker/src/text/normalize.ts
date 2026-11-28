import { createHash } from "node:crypto";

export interface NormalizedText {
  text: string;
  /** starts[i] / ends[i]: the [start, end) range in the original string that produced normalized char i. */
  starts: number[];
  ends: number[];
}

// Typographic variants that PDFs and LLMs routinely swap without changing the words.
const FOLD: Record<string, string> = { "‘": "'", "’": "'", "“": '"', "”": '"', "–": "-", "—": "-", "−": "-" };
const INVISIBLE = new Set(["­", "​", "‌", "‍", "﻿"]);
const WHITESPACE = /^\s+$/u;

/**
 * Normalizes text for comparison: NFKC (ligatures, full-width forms), typographic quotes and
 * dashes folded to ASCII, invisible characters dropped, whitespace runs collapsed to one space.
 * Case is preserved: "verbatim" still means the same letters. Keeps a map back to the original.
 */
export function normalizeWithMap(original: string): NormalizedText {
  const out: string[] = [];
  const starts: number[] = [];
  const ends: number[] = [];
  let i = 0;
  for (const ch of original) {
    const start = i;
    const end = i + ch.length;
    i = end;
    if (INVISIBLE.has(ch)) continue;
    const n = (FOLD[ch] ?? ch).normalize("NFKC");
    if (WHITESPACE.test(n)) {
      if (out.length > 0 && out[out.length - 1] !== " ") {
        out.push(" ");
        starts.push(start);
        ends.push(end);
      }
      continue;
    }
    for (const c of n) {
      const folded = FOLD[c] ?? c;
      for (const piece of folded) {
        out.push(piece);
        starts.push(start);
        ends.push(end);
      }
    }
  }
  while (out.length > 0 && out[out.length - 1] === " ") {
    out.pop();
    starts.pop();
    ends.pop();
  }
  return { text: out.join(""), starts, ends };
}

export function normalizeText(original: string): string {
  return normalizeWithMap(original).text;
}

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

export interface EvidenceSpan {
  /** The exact passage as it appears in the document. */
  text: string;
  start: number;
  end: number;
}

// Models often end a quote with a different sentence mark than the document has ("deposit." vs "deposit,").
// Those marks at the very edges carry no meaning; everything inside the quote must still match exactly.
const EDGE_NOISE = /^[\s.,;:]+|[\s.,;:]+$/g;

/** Finds `quote` in `doc` (both compared normalized) and returns the original passage and offsets. */
export function findEvidenceSpan(original: string, doc: NormalizedText, quote: string): EvidenceSpan | null {
  const needle = normalizeText(quote).replace(EDGE_NOISE, "");
  if (needle.length === 0) return null;
  const at = doc.text.indexOf(needle);
  if (at === -1) return null;
  const start = doc.starts[at];
  const end = doc.ends[at + needle.length - 1];
  return { text: original.slice(start, end), start, end };
}
