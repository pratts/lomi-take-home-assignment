import { Global, Module } from "@nestjs/common";
import { AuditModule } from "./audit/audit.module";
import { AuthModule } from "./auth/auth.module";
import { AppConfig } from "./config/app-config";
import { PrismaService } from "./prisma/prisma.service";

@Global()
@Module({
  providers: [{ provide: AppConfig, useFactory: () => new AppConfig() }, PrismaService],
  exports: [AppConfig, PrismaService],
})
class CoreModule {}

@Module({ imports: [CoreModule, AuditModule, AuthModule] })
export class AppModule {}
