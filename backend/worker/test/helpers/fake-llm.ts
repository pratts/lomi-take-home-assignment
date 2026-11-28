import type { ExtractionPrompt, LlmProvider } from "../../src/llm/llm-provider";

export type Answer = Array<{ field: string; value: string | null; evidence: string | null; reason?: string | null }>;

/** Scripted LLM: records every call and replies with whatever `reply` returns. */
export class FakeLlm implements LlmProvider {
  readonly name = "fake";
  readonly model = "fake-1";
  readonly calls: ExtractionPrompt[] = [];
  delayMs = 0;
  constructor(public reply: (prompt: ExtractionPrompt) => string | Promise<string>) {}

  async complete(prompt: ExtractionPrompt): Promise<string> {
    this.calls.push(prompt);
    if (this.delayMs) await new Promise((r) => setTimeout(r, this.delayMs));
    return this.reply(prompt);
  }
}

export const answer = (items: Answer): string => JSON.stringify({ values: items.map((i) => ({ reason: null, ...i })) });
