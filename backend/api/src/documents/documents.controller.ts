import { BadRequestException, Body, Controller, Param, Post, UploadedFile, UseInterceptors } from "@nestjs/common";
import { FileInterceptor } from "@nestjs/platform-express";
import { multipartDocumentSchema } from "@app/contracts";
import { MAX_UPLOAD_BYTES } from "../config/runtime-config";
import { MinRole } from "../auth/decorators/min-role";
import { CurrentUser, type RequestUser } from "../auth/decorators/current-user";
import { ZodValidationPipe } from "../common/zod-validation.pipe";
import { DocumentIngestService, type IngestResult } from "./document-ingest.service";

const fileUpload = () => FileInterceptor("file", { limits: { fileSize: MAX_UPLOAD_BYTES, files: 1 } });

/** Multipart uploads: the file passes through the API. */
@Controller("documents")
export class DocumentsController {
  constructor(private readonly ingest: DocumentIngestService) {}

  @Post()
  @MinRole("creator")
  @UseInterceptors(fileUpload())
  async create(
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body(new ZodValidationPipe(multipartDocumentSchema)) body: { type: string; title?: string },
    @CurrentUser() user: RequestUser,
  ): Promise<IngestResult> {
    if (!file) throw new BadRequestException('Missing "file" field');
    return this.ingest.ingestNewDocument({ type: body.type, title: body.title ?? file.originalname, filename: file.originalname, data: file.buffer, userId: user.id });
  }

  @Post(":id/versions")
  @MinRole("creator")
  @UseInterceptors(fileUpload())
  async addVersion(@Param("id") id: string, @UploadedFile() file: Express.Multer.File | undefined, @CurrentUser() user: RequestUser): Promise<IngestResult> {
    if (!file) throw new BadRequestException('Missing "file" field');
    return this.ingest.ingestNewVersion(id, { filename: file.originalname, data: file.buffer, userId: user.id });
  }
}
