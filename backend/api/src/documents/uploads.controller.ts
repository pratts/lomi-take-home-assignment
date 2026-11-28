import { Body, Controller, HttpCode, Param, ParseUUIDPipe, Post } from "@nestjs/common";
import { createUploadSchema, createVersionUploadSchema, type CreateUploadDto, type CreateVersionUploadDto } from "@app/contracts";
import { CurrentUser, type RequestUser } from "../auth/decorators/current-user";
import { MinRole } from "../auth/decorators/min-role";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { UploadCompletionService, type CompletionResult } from "./upload-completion.service";
import { UploadTargetService, type UploadTargetResult } from "./upload-target.service";

/** Signed-URL flow: the file goes straight to storage, never through the API. */
@Controller()
export class UploadsController {
  constructor(
    private readonly targets: UploadTargetService,
    private readonly completion: UploadCompletionService,
  ) {}

  @Post("uploads")
  @MinRole("creator")
  newDocument(@Body(new ZodValidationPipe(createUploadSchema)) dto: CreateUploadDto, @CurrentUser() user: RequestUser): Promise<UploadTargetResult> {
    return this.targets.forNewDocument(dto, user.id);
  }

  @Post("documents/:id/uploads")
  @MinRole("creator")
  newVersion(@Param("id") id: string, @Body(new ZodValidationPipe(createVersionUploadSchema)) dto: CreateVersionUploadDto, @CurrentUser() user: RequestUser): Promise<UploadTargetResult> {
    return this.targets.forNewVersion(id, dto, user.id);
  }

  @Post("versions/:id/complete")
  @HttpCode(200)
  @MinRole("creator")
  complete(@Param("id", ParseUUIDPipe) id: string, @CurrentUser() user: RequestUser): Promise<CompletionResult> {
    return this.completion.complete(id, user.id);
  }
}
