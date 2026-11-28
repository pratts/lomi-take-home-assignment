import { BadRequestException, Controller, ForbiddenException, HttpCode, Inject, NotFoundException, Param, Put, Query, Req } from "@nestjs/common";
import type { Request } from "express";
import { LocalStorageAdapter, type StorageAdapter } from "@app/storage";
import { Public } from "../auth/decorators/public";
import { STORAGE } from "./storage.tokens";

/**
 * Receives uploads for the local storage driver. It plays the role S3 plays in production:
 * it is authenticated by the signed URL alone (no cookie), and only exists for STORAGE_DRIVER=local.
 */
@Controller("storage/upload")
export class LocalUploadController {
  constructor(@Inject(STORAGE) private readonly storage: StorageAdapter) {}

  @Public()
  @Put("*key")
  @HttpCode(204)
  async upload(@Param("key") keyParts: string[] | string, @Query() q: Record<string, string>, @Req() req: Request): Promise<void> {
    if (!(this.storage instanceof LocalStorageAdapter)) throw new NotFoundException();
    const key = Array.isArray(keyParts) ? keyParts.join("/") : keyParts;
    const size = Number(q.size);
    if (!this.storage.verifyUpload(key, Number(q.exp), size, String(q.sig ?? ""))) {
      throw new ForbiddenException("Invalid or expired upload URL");
    }
    const body = req.body as unknown;
    if (!Buffer.isBuffer(body) || body.length !== size) {
      throw new BadRequestException("Body size does not match the size the upload URL was issued for");
    }
    await this.storage.put(key, body);
  }
}
