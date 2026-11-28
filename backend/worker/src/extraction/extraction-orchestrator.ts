import { Inject, Injectable, Logger } from "@nestjs/common";
import { CarryOverPlanner } from "../carry-over/carry-over-planner";
import { copyValuesForIdenticalText } from "../carry-over/identical-copy";
import { PreviousVersionLoader, type PreviousVersion } from "../carry-over/previous-version.loader";
import { DOCUMENT_FIELDS, type DocumentType, type FieldSpec } from "@app/contracts";
import type { StorageAdapter } from "@app/storage";
import { WorkerConfig } from "../config/worker-config";
import { parseLlmResponse } from "../llm/extraction-schema";
import { LLM, type LlmProvider } from "../llm/llm-provider";
import { PromptBuilder } from "../llm/prompt-builder";
import { PDF_TEXT_EXTRACTOR, type PdfTextExtractor } from "../pdf/pdf-text-extractor";
import { PrismaService } from "../prisma/prisma.service";
import { STORAGE } from "../storage.token";
import { normalizeText, sha256Hex } from "../text/normalize";
import { EvidenceValidator, type ValidatedValue } from "./evidence-validator";
import { toSafeMessage } from "./error-message";
import { ExtractionWriter } from "./extraction-writer";
import { JobClaimer } from "./job-claimer";
import { LeaseKeeper } from "./lease-keeper";
import { WorkerPublisher } from "../queue/extraction-publisher.service";

export type RunOutcome = "extracted" | "failed" | "skipped" | "blocked";

/** Runs one extraction end to end by coordinating the single-purpose pieces. Never throws for extraction failures. */
@Injectable()
export class ExtractionOrchestrator {
  private readonly logger = new Logger(ExtractionOrchestrator.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly claimer: JobClaimer,
    private readonly prompts: PromptBuilder,
    private readonly validator: EvidenceValidator,
    private readonly writer: ExtractionWriter,
    private readonly leases: LeaseKeeper,
    private readonly previousVersions: PreviousVersionLoader,
    private readonly planner: CarryOverPlanner,
    private readonly publisher: WorkerPublisher,
    private readonly config: WorkerConfig,
    @Inject(STORAGE) private readonly storage: StorageAdapter,
    @Inject(PDF_TEXT_EXTRACTOR) private readonly pdf: PdfTextExtractor,
    @Inject(LLM) private readonly llm: LlmProvider,
  ) {}

  async run(versionId: string): Promise<RunOutcome> {
    const claim = await this.claimer.claim(versionId);
    if (claim.kind === "blocked") {
      // Re-published when the earlier version finishes (see enqueueNext) or by the sweeper.
      this.logger.log(`version ${versionId}: waiting for an earlier version of the same document`);
      return "blocked";
    }
    if (claim.kind === "unavailable") {
      this.logger.log(`version ${versionId}: nothing to claim (already running, done or failed)`);
      return "skipped";
    }

    const stopLease = this.leases.start(claim.jobId);
    let outcome: RunOutcome;
    try {
      await this.extract(versionId);
      outcome = "extracted";
    } catch (err) {
      const message = toSafeMessage(err);
      this.logger.warn(`version ${versionId}: extraction failed: ${message}`);
      await this.writer.fail(versionId, claim.jobId, message);
      outcome = "failed";
    } finally {
      stopLease();
    }
    await this.enqueueNext(versionId);
    return outcome;
  }

  /** A finished version unblocks the next queued version of the same document. */
  private async enqueueNext(versionId: string): Promise<void> {
    try {
      const done = await this.prisma.documentVersion.findUnique({ where: { id: versionId }, select: { documentId: true } });
      if (!done) return;
      const next = await this.prisma.extractionJob.findFirst({
        where: { status: "queued", version: { documentId: done.documentId, uploadStatus: "verified" } },
        orderBy: { version: { versionNo: "asc" } },
        select: { versionId: true },
      });
      if (next) await this.publisher.enqueue(next.versionId);
    } catch (err) {
      this.logger.warn(`could not schedule the next version: ${(err as Error).message}`); // the sweeper will
    }
  }

  private async extract(versionId: string): Promise<void> {
    const version = await this.prisma.documentVersion.findUniqueOrThrow({ where: { id: versionId }, include: { document: true, jobs: { where: { status: "running" }, take: 1 } } });
    const fields = DOCUMENT_FIELDS[version.document.type as DocumentType];
    if (!fields) throw new Error(`No field definitions for document type "${version.document.type}"`);

    const { text } = await this.pdf.extract(await this.storage.read(version.fileKey));
    if (!text.trim()) throw new Error("PDF contains no extractable text (it may be a scanned image)");
    if (text.length > this.config.maxParsedTextChars) throw new Error(`PDF text is too long (${text.length} chars, limit ${this.config.maxParsedTextChars})`);
    const textHash = sha256Hex(normalizeText(text));
    await this.prisma.documentVersion.update({ where: { id: versionId }, data: { parsedText: text, textHash } });

    const previous = await this.previousVersions.loadFor(versionId);
    const identical = previous !== null && previous.textHash === textHash;
    const values = identical ? await this.copyFromPrevious(versionId, previous, text) : await this.askModel(versionId, version.document.type, fields, text);

    // Identical documents are copied but still go through review (auto-approving them is a planned setting).
    const links = this.planner.plan(values, previous?.values ?? [], { carryReviews: !identical });
    const jobId = version.jobs[0]?.id;
    if (!jobId) throw new Error("Lost the job claim before saving results");
    if (await this.writer.complete(versionId, jobId, values, links)) {
      const carried = [...links.values()].filter((l) => l.carry).length;
      this.logger.log(`version ${versionId}: extracted ${values.filter((v) => !v.isGap).length}/${values.length} values${previous ? `, ${carried} carried over from v${previous.versionNo}${identical ? " (identical text, no model call)" : ""}` : ""}`);
    }
  }

  private async copyFromPrevious(versionId: string, previous: PreviousVersion, text: string): Promise<ValidatedValue[]> {
    await this.prisma.extractionRun.create({
      data: { versionId, provider: "carry-over", model: "identical-text", prompt: "", rawResponse: `The text is identical to version ${previous.versionNo} once layout is ignored, so its values were copied and the model was not called.` },
    });
    return copyValuesForIdenticalText(previous.values, text);
  }

  private async askModel(versionId: string, documentType: string, fields: FieldSpec[], text: string): Promise<ValidatedValue[]> {
    const prompt = this.prompts.build({ documentType, fields, text });
    const run = await this.prisma.extractionRun.create({
      data: { versionId, provider: this.llm.name, model: this.llm.model, prompt: `${prompt.system}\n\n---\n\n${prompt.user}` },
    });

    let raw: string;
    try {
      raw = await this.llm.complete(prompt);
    } catch (err) {
      await this.prisma.extractionRun.update({ where: { id: run.id }, data: { error: toSafeMessage(err) } });
      throw err;
    }
    await this.prisma.extractionRun.update({ where: { id: run.id }, data: { rawResponse: raw } });
    return this.validator.validate(fields, parseLlmResponse(raw), text);
  }
}
