import { MockOpenAi } from "./mock-openai";

/** Run a free local OpenAI stand-in for demos: OPENAI_BASE_URL=http://127.0.0.1:4010/v1 */
const mock = new MockOpenAi({ port: Number(process.env.PORT ?? 4010), delayMs: Number(process.env.DELAY_MS ?? 0) });
await mock.start();
console.log(`mock OpenAI listening on ${mock.baseUrl}`);
