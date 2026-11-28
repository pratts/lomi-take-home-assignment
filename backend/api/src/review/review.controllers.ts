import { Body, Controller, Get, HttpCode, Param, ParseIntPipe, ParseUUIDPipe, Post, Query } from "@nestjs/common";
import { listQuerySchema, reviewRequestSchema, type DocumentDetail, type Progress, type ReviewRequest, type ReviewResponse, type ValueView, type VersionSummary } from "@app/contracts";
import { CurrentUser, type RequestUser } from "../auth/decorators/current-user";
import { MinRole } from "../auth/decorators/min-role";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { DocumentQueries } from "./document-queries.service";
import { ReviewService } from "./review.service";

@Controller("documents")
@MinRole("read_only")
export class DocumentsReadController {
  constructor(private readonly queries: DocumentQueries) {}

  @Get()
  list(@Query(new ZodValidationPipe(listQuerySchema)) q: { limit: number; offset: number }) {
    return this.queries.list(q.limit, q.offset);
  }

  @Get(":id")
  detail(@Param("id") id: string): Promise<DocumentDetail> {
    return this.queries.detail(id);
  }

  @Get(":id/versions")
  versions(@Param("id") id: string): Promise<VersionSummary[]> {
    return this.queries.versions(id);
  }

  @Get(":id/progress")
  progress(@Param("id") id: string, @Query("version", new ParseIntPipe({ optional: true })) version?: number): Promise<Progress> {
    return this.queries.progressOf(id, version);
  }
}

@Controller("versions")
@MinRole("read_only")
export class VersionsReadController {
  constructor(private readonly queries: DocumentQueries) {}

  @Get(":id")
  detail(@Param("id", ParseUUIDPipe) id: string): Promise<{ documentId: string; version: VersionSummary; values: ValueView[] }> {
    return this.queries.versionDetail(id);
  }

  @Get(":id/text")
  text(@Param("id", ParseUUIDPipe) id: string): Promise<{ versionId: string; text: string | null }> {
    return this.queries.versionText(id);
  }
}

@Controller("values")
export class ValuesController {
  constructor(private readonly reviews: ReviewService) {}

  @Post(":id/review")
  @HttpCode(200)
  @MinRole("reviewer")
  review(@Param("id", ParseUUIDPipe) id: string, @Body(new ZodValidationPipe(reviewRequestSchema)) dto: ReviewRequest, @CurrentUser() user: RequestUser): Promise<ReviewResponse> {
    return this.reviews.review(id, user, dto);
  }
}
