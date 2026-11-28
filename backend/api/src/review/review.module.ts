import { Module } from "@nestjs/common";
import { DocumentQueries } from "./document-queries.service";
import { ProgressService } from "./progress.service";
import { DocumentsReadController, ValuesController, VersionsReadController } from "./review.controllers";
import { ReviewService } from "./review.service";

@Module({
  controllers: [DocumentsReadController, VersionsReadController, ValuesController],
  providers: [ProgressService, DocumentQueries, ReviewService],
})
export class ReviewModule {}
