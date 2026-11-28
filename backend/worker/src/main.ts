import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { createLogger } from "@app/logger";
import { AppModule } from "./app.module";

async function bootstrap() {
  const log = createLogger({ service: "worker" });
  const app = await NestFactory.createApplicationContext(AppModule);
  app.enableShutdownHooks();
  log.info("worker started");
}

bootstrap().catch((err) => {
  console.error(err);
  process.exit(1);
});
