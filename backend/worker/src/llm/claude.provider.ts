import Anthropic from "@anthropic-ai/sdk";
import { LlmError, type ExtractionPrompt, type LlmProvider } from "./llm-provider";

export interface ClaudeOptions {
  client: Anthropic;
  model: string;
  maxTokens?: number;
}

/**
 * Uses structured outputs (output_config.format), not forced tool use, which newer Claude
 * models reject. No sampling parameters are sent: they are not accepted on current models.
 */
export class ClaudeProvider implements LlmProvider {
  readonly name = "claude";
  readonly model: string;

  constructor(private readonly opts: ClaudeOptions) {
    this.model = opts.model;
  }

  async complete(prompt: ExtractionPrompt): Promise<string> {
    const res = await this.opts.client.messages.create({
      model: this.opts.model,
      max_tokens: this.opts.maxTokens ?? 16000,
      system: prompt.system,
      messages: [{ role: "user", content: prompt.user }],
      output_config: { format: { type: "json_schema", schema: prompt.schema } },
    });
    if (res.stop_reason === "refusal") {
      throw new LlmError(`Claude refused the request${res.stop_details?.category ? ` (${res.stop_details.category})` : ""}`);
    }
    if (res.stop_reason === "max_tokens") throw new LlmError("Claude response was cut off (max tokens)");
    const text = res.content.flatMap((b) => (b.type === "text" ? [b.text] : [])).join("");
    if (!text) throw new LlmError("Claude returned an empty reply");
    return text;
  }
}
