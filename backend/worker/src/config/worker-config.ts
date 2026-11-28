import { z } from "zod";

const schema = z.object({
  REDIS_URL: z.string().default("redis://localhost:6379"),
  WORKER_CONCURRENCY: z.coerce.number().int().positive().default(2),
  EXTRACTION_LEASE_SECONDS: z.coerce.number().int().positive().default(300),
  MAX_PARSED_TEXT_CHARS: z.coerce.number().int().positive().default(200_000),
  LLM_PROVIDER: z.enum(["openai", "claude"]).default("openai"),
  LLM_TIMEOUT_MS: z.coerce.number().int().positive().default(90_000),
  LLM_TEMPERATURE: z.coerce.number().min(0).max(2).optional(),
  OPENAI_API_KEY: z.string().optional(),
  OPENAI_MODEL: z.string().optional(),
  OPENAI_BASE_URL: z.string().optional(),
  ANTHROPIC_API_KEY: z.string().optional(),
  ANTHROPIC_MODEL: z.string().optional(),
});

export class WorkerConfig {
  readonly redisUrl: string;
  readonly concurrency: number;
  readonly leaseSeconds: number;
  readonly maxParsedTextChars: number;
  readonly llm: {
    provider: "openai" | "claude";
    timeoutMs: number;
    temperature?: number;
    apiKey: string;
    model: string;
    baseUrl?: string;
  };

  constructor(env: NodeJS.ProcessEnv = process.env) {
    const e = schema.parse(env);
    this.redisUrl = e.REDIS_URL;
    this.concurrency = e.WORKER_CONCURRENCY;
    this.leaseSeconds = e.EXTRACTION_LEASE_SECONDS;
    this.maxParsedTextChars = e.MAX_PARSED_TEXT_CHARS;

    const prefix = e.LLM_PROVIDER === "openai" ? "OPENAI" : "ANTHROPIC";
    const apiKey = e.LLM_PROVIDER === "openai" ? e.OPENAI_API_KEY : e.ANTHROPIC_API_KEY;
    const model = e.LLM_PROVIDER === "openai" ? e.OPENAI_MODEL : e.ANTHROPIC_MODEL;
    if (!apiKey) throw new Error(`${prefix}_API_KEY is required when LLM_PROVIDER=${e.LLM_PROVIDER}`);
    if (!model) throw new Error(`${prefix}_MODEL is required when LLM_PROVIDER=${e.LLM_PROVIDER}`);
    this.llm = { provider: e.LLM_PROVIDER, timeoutMs: e.LLM_TIMEOUT_MS, temperature: e.LLM_TEMPERATURE, apiKey, model, baseUrl: e.LLM_PROVIDER === "openai" ? e.OPENAI_BASE_URL : undefined };
  }
}
