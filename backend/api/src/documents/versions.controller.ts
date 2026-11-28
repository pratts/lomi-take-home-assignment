import { Controller, HttpCode, Param, ParseUUIDPipe, Post } from "@nestjs/common";
import { CurrentUser, type RequestUser } from "../auth/decorators/current-user";
import { MinRole } from "../auth/decorators/min-role";
import { ExtractionRetryService, type RetryResult } from "./extraction-retry.service";

@Controller("versions")
export class VersionsController {
  constructor(private readonly retries: ExtractionRetryService) {}

  @Post(":id/retry")
  @HttpCode(202)
  @MinRole("reviewer")
  retry(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: RequestUser): Promise<RetryResult> {
    return this.retries.retry(id, user.id);
  }
}
