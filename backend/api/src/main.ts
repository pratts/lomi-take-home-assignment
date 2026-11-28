import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import cookieParser from "cookie-parser";
import type { NestExpressApplication } from "@nestjs/platform-express";
import { createLogger } from "@app/logger";
import { AppModule } from "./app.module";
import { AppConfig } from "./config/app-config";

async function bootstrap() {
  const log = createLogger({ service: "api" });
  const app = await NestFactory.create<NestExpressApplication>(AppModule, { bufferLogs: false });
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use(cookieParser());
  app.enableShutdownHooks();
  const { port } = app.get(AppConfig);
  await app.listen(port, "0.0.0.0");
  log.info({ port }, "api listening");
}

bootstrap().catch((err) => {
  console.error(err);
  process.exit(1);
});
