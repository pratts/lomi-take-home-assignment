import { describe, expect, it, vi } from "vitest";
import type Anthropic from "@anthropic-ai/sdk";
import type OpenAI from "openai";
import { ClaudeProvider } from "./claude.provider";
import { LlmError } from "./llm-provider";
import { OpenAiProvider } from "./openai.provider";

const prompt = { system: "SYS", user: "USER", schema: { type: "object" } };

const openAi = (choice: unknown, temperature?: number) => {
  const create = vi.fn().mockResolvedValue({ choices: choice === undefined ? [] : [choice] });
  const provider = new OpenAiProvider({ client: { chat: { completions: { create } } } as unknown as OpenAI, model: "m1", temperature });
  return { create, provider };
};
const ok = (content: string | null, extra: object = {}) => ({ finish_reason: "stop", message: { content, refusal: null }, ...extra });

describe("OpenAiProvider", () => {
  it("sends a strict json_schema request and returns the reply text", async () => {
    const { create, provider } = openAi(ok('{"values":[]}'));
    expect(await provider.complete(prompt)).toBe('{"values":[]}');
    const req = create.mock.calls[0][0];
    expect(req).toMatchObject({ model: "m1", response_format: { type: "json_schema", json_schema: { name: "extraction", strict: true, schema: prompt.schema } } });
    expect(req.messages).toEqual([{ role: "system", content: "SYS" }, { role: "user", content: "USER" }]);
    expect("temperature" in req).toBe(false);
  });
  it("sends temperature only when configured", async () => {
    const { create, provider } = openAi(ok("{}"), 0);
    await provider.complete(prompt);
    expect(create.mock.calls[0][0].temperature).toBe(0);
  });
  it.each([
    ["no choices", undefined, /no choices/],
    ["a refusal", { finish_reason: "stop", message: { content: null, refusal: "no" } }, /refused/],
    ["truncation", ok("{", { finish_reason: "length" }), /cut off/],
    ["content filter", ok("x", { finish_reason: "content_filter" }), /content filter/],
    ["an empty reply", ok(null), /empty/],
  ])("throws LlmError on %s", async (_n, choice, msg) => {
    await expect(openAi(choice).provider.complete(prompt)).rejects.toThrow(LlmError);
    await expect(openAi(choice).provider.complete(prompt)).rejects.toThrow(msg);
  });
  it("lets transport errors propagate unchanged", async () => {
    const create = vi.fn().mockRejectedValue(new Error("429 rate limited"));
    const p = new OpenAiProvider({ client: { chat: { completions: { create } } } as unknown as OpenAI, model: "m" });
    await expect(p.complete(prompt)).rejects.toThrow("429 rate limited");
  });
});

const claude = (res: object) => {
  const create = vi.fn().mockResolvedValue(res);
  return { create, provider: new ClaudeProvider({ client: { messages: { create } } as unknown as Anthropic, model: "claude-x" }) };
};

describe("ClaudeProvider", () => {
  it("uses structured outputs, no sampling params and no forced tool choice", async () => {
    const { create, provider } = claude({ stop_reason: "end_turn", content: [{ type: "text", text: '{"values":[]}' }] });
    expect(await provider.complete(prompt)).toBe('{"values":[]}');
    const req = create.mock.calls[0][0];
    expect(req).toMatchObject({ model: "claude-x", system: "SYS", output_config: { format: { type: "json_schema", schema: prompt.schema } } });
    expect(req.messages).toEqual([{ role: "user", content: "USER" }]);
    for (const k of ["temperature", "top_p", "top_k", "tool_choice", "tools"]) expect(k in req).toBe(false);
  });
  it("joins multiple text blocks and ignores non-text blocks", async () => {
    const { provider } = claude({ stop_reason: "end_turn", content: [{ type: "thinking", thinking: "" }, { type: "text", text: "{" }, { type: "text", text: "}" }] });
    expect(await provider.complete(prompt)).toBe("{}");
  });
  it.each([
    ["a refusal", { stop_reason: "refusal", stop_details: { category: "cyber" }, content: [] }, /refused.*cyber/],
    ["truncation", { stop_reason: "max_tokens", content: [{ type: "text", text: "{" }] }, /cut off/],
    ["an empty reply", { stop_reason: "end_turn", content: [] }, /empty/],
  ])("throws LlmError on %s", async (_n, res, msg) => {
    await expect(claude(res).provider.complete(prompt)).rejects.toThrow(LlmError);
    await expect(claude(res).provider.complete(prompt)).rejects.toThrow(msg);
  });
});
