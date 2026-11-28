import { Injectable } from "@nestjs/common";
import { fieldValueError, type FieldSpec } from "@app/contracts";
import type { LlmItem } from "../llm/extraction-schema";
import { findEvidenceSpan, normalizeText, normalizeWithMap, sha256Hex } from "../text/normalize";

export interface ValidatedValue {
  field: string;
  value: string | null;
  evidence: string | null;
  evidenceStart: number | null;
  evidenceEnd: number | null;
  evidenceHash: string | null;
  isGap: boolean;
  gapReason: string | null;
}

/** For numbers, the digits the model reports must actually be in the passage it quotes. */
function numberSupportedByEvidence(value: string, evidence: string): boolean {
  const flat = evidence.replace(/[,\s$%]/g, "");
  const trimmed = value.replace(/\.0+$/, "");
  return flat.includes(value) || flat.includes(trimmed);
}

const gap = (field: string, reason: string): ValidatedValue => ({ field, value: null, evidence: null, evidenceStart: null, evidenceEnd: null, evidenceHash: null, isGap: true, gapReason: reason });

/**
 * The hallucination defence. A value is kept only if its quoted evidence appears in the parsed
 * text of the version being extracted. Anything else becomes a gap with a reason; nothing is guessed.
 */
@Injectable()
export class EvidenceValidator {
  validate(fields: FieldSpec[], items: LlmItem[], parsedText: string): ValidatedValue[] {
    const doc = normalizeWithMap(parsedText);
    return fields.map((spec) => {
      const item = items.find((i) => i.field === spec.field);
      if (!item) return gap(spec.field, "Model returned no entry for this field");

      const value = item.value?.trim() ?? "";
      if (!value) return gap(spec.field, item.reason?.trim() || "Not found in the document");
      if (!item.evidence?.trim()) return gap(spec.field, "No supporting evidence was quoted for the value");

      const span = findEvidenceSpan(parsedText, doc, item.evidence);
      if (!span) return gap(spec.field, `Quoted evidence not found verbatim in the document: "${item.evidence.trim().slice(0, 160)}"`);

      const bad = fieldValueError(spec.type, value);
      if (bad) return gap(spec.field, bad);
      if ((spec.type === "money" || spec.type === "number" || spec.type === "percent") && !numberSupportedByEvidence(value, span.text)) {
        return gap(spec.field, "Value is not supported by the quoted evidence");
      }

      return {
        field: spec.field,
        value,
        evidence: span.text,
        evidenceStart: span.start,
        evidenceEnd: span.end,
        evidenceHash: sha256Hex(normalizeText(span.text)),
        isGap: false,
        gapReason: null,
      };
    });
  }
}
