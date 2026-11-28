import OpenAI from "openai";
import { LlmError, type ExtractionPrompt, type LlmProvider } from "./llm-provider";

export interface OpenAiOptions {
  client: OpenAI;
  model: string;
  /** Omitted unless set: some models reject non-default sampling parameters. */
  temperature?: number;
}

export class OpenAiProvider implements LlmProvider {
  readonly name = "openai";
  readonly model: string;

  constructor(private readonly opts: OpenAiOptions) {
    this.model = opts.model;
  }

  async complete(prompt: ExtractionPrompt): Promise<string> {
    const res = await this.opts.client.chat.completions.create({
      model: this.opts.model,
      messages: [
        { role: "system", content: prompt.system },
        { role: "user", content: prompt.user },
      ],
      response_format: { type: "json_schema", json_schema: { name: "extraction", strict: true, schema: prompt.schema } },
      ...(this.opts.temperature !== undefined ? { temperature: this.opts.temperature } : {}),
    });
    const choice = res.choices[0];
    if (!choice) throw new LlmError("OpenAI returned no choices");
    if (choice.message.refusal) throw new LlmError(`OpenAI refused the request: ${choice.message.refusal}`);
    if (choice.finish_reason === "length") throw new LlmError("OpenAI response was cut off (max tokens)");
    if (choice.finish_reason === "content_filter") throw new LlmError("OpenAI response blocked by content filter");
    if (!choice.message.content) throw new LlmError("OpenAI returned an empty reply");
    return choice.message.content;
  }
}
