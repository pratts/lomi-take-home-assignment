import { Global, Module } from "@nestjs/common";
import { createStorage } from "@app/storage";
import { AuditModule } from "./audit/audit.module";
import { AuthModule } from "./auth/auth.module";
import { AppConfig } from "./config/app-config";
import { RuntimeConfig } from "./config/runtime-config";
import { DocumentsModule } from "./documents/documents.module";
import { PrismaService } from "./prisma/prisma.service";
import { STORAGE } from "./storage/storage.tokens";

@Global()
@Module({
  providers: [
    { provide: AppConfig, useFactory: () => new AppConfig() },
    { provide: RuntimeConfig, useFactory: () => new RuntimeConfig() },
    { provide: STORAGE, useFactory: () => createStorage() },
    PrismaService,
  ],
  exports: [AppConfig, RuntimeConfig, STORAGE, PrismaService],
})
class CoreModule {}

@Module({ imports: [CoreModule, AuditModule, AuthModule, DocumentsModule] })
export class AppModule {}
