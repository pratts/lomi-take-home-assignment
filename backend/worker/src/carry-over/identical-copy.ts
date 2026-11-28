import type { ValidatedValue } from "../extraction/evidence-validator";
import { findEvidenceSpan, normalizeWithMap } from "../text/normalize";
import type { PreviousValue } from "./carry-over-planner";

/**
 * When a new version's text is identical to the previous one (apart from layout), the answer is
 * already known: copy the previous values instead of asking the model again. Offsets are
 * recomputed because the text may sit at different positions in the new document.
 */
export function copyValuesForIdenticalText(previous: PreviousValue[], parsedText: string): ValidatedValue[] {
  const doc = normalizeWithMap(parsedText);
  return previous.map((p) => {
    if (p.isGap || p.value === null || p.evidence === null) {
      return { field: p.field, value: null, evidence: null, evidenceStart: null, evidenceEnd: null, evidenceHash: null, isGap: true, gapReason: p.gapReason ?? "Not found in the document" };
    }
    const span = findEvidenceSpan(parsedText, doc, p.evidence);
    return { field: p.field, value: p.value, evidence: span?.text ?? p.evidence, evidenceStart: span?.start ?? null, evidenceEnd: span?.end ?? null, evidenceHash: p.evidenceHash, isGap: false, gapReason: null };
  });
}
