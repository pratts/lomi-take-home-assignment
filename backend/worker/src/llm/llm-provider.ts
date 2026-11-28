import type { FieldSpec } from "@app/contracts";

export interface ExtractionPrompt {
  system: string;
  user: string;
  /** JSON Schema the response must satisfy. */
  schema: Record<string, unknown>;
}

export interface PromptInput {
  documentType: string;
  fields: FieldSpec[];
  text: string;
}

/** One API call: send the prompt, return the model's raw JSON text. Nothing else. */
export interface LlmProvider {
  readonly name: string;
  readonly model: string;
  complete(prompt: ExtractionPrompt): Promise<string>;
}

/** The model could not or would not produce a usable answer (refusal, truncation, empty reply, bad JSON). */
export class LlmError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LlmError";
  }
}

export const LLM = Symbol("LLM");
