import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { createLogger } from "@app/logger";
import { AppModule } from "./app.module";
import { AppConfig } from "./config/app-config";
import { configureApp } from "./configure-app";

async function bootstrap() {
  const log = createLogger({ service: "api" });
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: false });
  configureApp(app);
  app.enableShutdownHooks();
  const { port } = app.get(AppConfig);
  await app.listen(port, "0.0.0.0");
  log.info({ port }, "api listening");
}

bootstrap().catch((err) => {
  console.error(err);
  process.exit(1);
});
