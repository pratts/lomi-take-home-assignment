import { Module } from "@nestjs/common";
import { ExtractionQueue } from "../queue/extraction-queue.service";
import { LocalUploadController } from "../storage/local-upload.controller";
import { DocumentIngestService } from "./document-ingest.service";
import { DocumentsController } from "./documents.controller";
import { ExtractionRetryService } from "./extraction-retry.service";
import { FixtureSeeder } from "./fixture-seeder";
import { UploadCompletionService } from "./upload-completion.service";
import { UploadExpirySweeper } from "./upload-expiry.sweeper";
import { UploadTargetService } from "./upload-target.service";
import { UploadsController } from "./uploads.controller";
import { VersionsController } from "./versions.controller";
import { VersionRegistry } from "./version-registry.service";

@Module({
  controllers: [DocumentsController, UploadsController, VersionsController, LocalUploadController],
  providers: [VersionRegistry, ExtractionQueue, DocumentIngestService, UploadTargetService, UploadCompletionService, UploadExpirySweeper, ExtractionRetryService, FixtureSeeder],
  exports: [FixtureSeeder, UploadExpirySweeper, ExtractionQueue],
})
export class DocumentsModule {}
