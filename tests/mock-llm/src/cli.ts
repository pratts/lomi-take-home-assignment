import { MockOpenAi } from "./mock-openai";

/**
 * A free local stand-in for the OpenAI chat API: answers are produced by simple rules, not a model.
 * For demos and tests without an API key. Point the worker at it with OPENAI_BASE_URL=http://host:PORT/v1.
 */
const mock = new MockOpenAi({ port: Number(process.env.PORT ?? 4010), delayMs: Number(process.env.DELAY_MS ?? 0), host: process.env.HOST ?? "127.0.0.1" });
mock.start().then(
  () => console.log(`mock OpenAI listening on ${mock.baseUrl}`),
  (err) => {
    console.error(err);
    process.exit(1);
  },
);
