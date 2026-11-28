import { z } from "zod";
import type { FieldSpec } from "@app/contracts";
import { LlmError } from "./llm-provider";

export const llmItemSchema = z.object({
  field: z.string(),
  value: z.string().nullable(),
  evidence: z.string().nullable(),
  reason: z.string().nullable(),
});
export type LlmItem = z.infer<typeof llmItemSchema>;

const responseSchema = z.object({ values: z.array(llmItemSchema) });

const nullableString = { anyOf: [{ type: "string" }, { type: "null" }] };

/** JSON Schema sent to the provider's structured-output mode. All keys required, no extras (strict-mode rules). */
export function buildJsonSchema(fields: FieldSpec[]): Record<string, unknown> {
  return {
    type: "object",
    additionalProperties: false,
    required: ["values"],
    properties: {
      values: {
        type: "array",
        items: {
          type: "object",
          additionalProperties: false,
          required: ["field", "value", "evidence", "reason"],
          properties: {
            field: { type: "string", enum: fields.map((f) => f.field) },
            value: nullableString,
            evidence: nullableString,
            reason: nullableString,
          },
        },
      },
    },
  };
}

/** Parses the model's raw reply. Anything that is not the agreed shape is an LlmError. */
export function parseLlmResponse(raw: string): LlmItem[] {
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    throw new LlmError("Model reply was not valid JSON");
  }
  const parsed = responseSchema.safeParse(json);
  if (!parsed.success) throw new LlmError(`Model reply did not match the expected shape: ${parsed.error.issues[0]?.message ?? "invalid"}`);
  return parsed.data.values;
}
