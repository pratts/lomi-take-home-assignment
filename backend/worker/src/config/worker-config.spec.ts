import { describe, expect, it } from "vitest";
import { WorkerConfig } from "./worker-config";

const env = (e: Record<string, string>) => e as NodeJS.ProcessEnv;

describe("WorkerConfig", () => {
  it("defaults to openai and requires its key and model", () => {
    expect(() => new WorkerConfig(env({}))).toThrow(/OPENAI_API_KEY is required/);
    expect(() => new WorkerConfig(env({ OPENAI_API_KEY: "k" }))).toThrow(/OPENAI_MODEL is required/);
    const c = new WorkerConfig(env({ OPENAI_API_KEY: "k", OPENAI_MODEL: "m" }));
    expect(c.llm).toMatchObject({ provider: "openai", apiKey: "k", model: "m" });
    expect(c.concurrency).toBe(2);
    expect(c.leaseSeconds).toBe(30);
  });
  it("switches to claude with LLM_PROVIDER and then needs the Anthropic settings", () => {
    expect(() => new WorkerConfig(env({ LLM_PROVIDER: "claude", OPENAI_API_KEY: "k", OPENAI_MODEL: "m" }))).toThrow(/ANTHROPIC_API_KEY is required/);
    const c = new WorkerConfig(env({ LLM_PROVIDER: "claude", ANTHROPIC_API_KEY: "a", ANTHROPIC_MODEL: "cm" }));
    expect(c.llm).toMatchObject({ provider: "claude", apiKey: "a", model: "cm" });
  });
  it("treats empty optional settings (as docker compose passes them) as unset", () => {
    const c = new WorkerConfig(env({ OPENAI_API_KEY: "k", OPENAI_MODEL: "m", LLM_TEMPERATURE: "", OPENAI_BASE_URL: "" }));
    expect(c.llm.temperature).toBeUndefined();
    expect(c.llm.baseUrl).toBeUndefined();
    expect(new WorkerConfig(env({ OPENAI_API_KEY: "k", OPENAI_MODEL: "m", LLM_TEMPERATURE: "0" })).llm.temperature).toBe(0);
  });
  it("rejects an unknown provider", () => {
    expect(() => new WorkerConfig(env({ LLM_PROVIDER: "gemini", OPENAI_API_KEY: "k", OPENAI_MODEL: "m" }))).toThrow();
  });
});
