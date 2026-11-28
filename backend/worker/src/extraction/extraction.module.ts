import { Module } from "@nestjs/common";
import { createStorage } from "@app/storage";
import Anthropic from "@anthropic-ai/sdk";
import OpenAI from "openai";
import { CarryOverPlanner } from "../carry-over/carry-over-planner";
import { PreviousVersionLoader } from "../carry-over/previous-version.loader";
import { WorkerConfig } from "../config/worker-config";
import { ClaudeProvider } from "../llm/claude.provider";
import { LLM, type LlmProvider } from "../llm/llm-provider";
import { OpenAiProvider } from "../llm/openai.provider";
import { PromptBuilder } from "../llm/prompt-builder";
import { PDF_TEXT_EXTRACTOR } from "../pdf/pdf-text-extractor";
import { UnpdfExtractor } from "../pdf/unpdf-extractor";
import { PrismaService } from "../prisma/prisma.service";
import { ExtractionWorkerService } from "../queue/extraction-worker.service";
import { STORAGE } from "../storage.token";
import { EvidenceValidator } from "./evidence-validator";
import { ExtractionOrchestrator } from "./extraction-orchestrator";
import { ExtractionWriter } from "./extraction-writer";
import { JobClaimer } from "./job-claimer";
import { LeaseKeeper } from "./lease-keeper";
import { RecoverySweeper } from "./recovery-sweeper";
import { WorkerPublisher } from "../queue/extraction-publisher.service";

function createLlm(config: WorkerConfig): LlmProvider {
  const { provider, apiKey, model, timeoutMs, temperature, baseUrl } = config.llm;
  if (provider === "claude") return new ClaudeProvider({ client: new Anthropic({ apiKey, timeout: timeoutMs }), model });
  return new OpenAiProvider({ client: new OpenAI({ apiKey, timeout: timeoutMs, baseURL: baseUrl }), model, temperature });
}

@Module({
  providers: [
    { provide: WorkerConfig, useFactory: () => new WorkerConfig() },
    { provide: STORAGE, useFactory: () => createStorage() },
    { provide: PDF_TEXT_EXTRACTOR, useClass: UnpdfExtractor },
    { provide: LLM, inject: [WorkerConfig], useFactory: createLlm },
    PrismaService,
    PromptBuilder,
    EvidenceValidator,
    ExtractionWriter,
    JobClaimer,
    PreviousVersionLoader,
    CarryOverPlanner,
    LeaseKeeper,
    WorkerPublisher,
    RecoverySweeper,
    ExtractionOrchestrator,
    ExtractionWorkerService,
  ],
  exports: [ExtractionOrchestrator, RecoverySweeper],
})
export class ExtractionModule {}
