import type { INestApplication } from "@nestjs/common";
import type { NestExpressApplication } from "@nestjs/platform-express";
import cookieParser from "cookie-parser";
import { raw } from "express";
import { MAX_UPLOAD_BYTES } from "./config/runtime-config";

/** Express-level setup shared by main.ts and the tests. */
export function configureApp(nest: INestApplication): void {
  const app = nest as NestExpressApplication;
  app.disable("x-powered-by");
  app.set("trust proxy", 1);
  app.use(cookieParser());
  // Local-driver signed uploads send the PDF as the raw request body, whatever its Content-Type.
  app.use("/storage/upload", raw({ type: () => true, limit: MAX_UPLOAD_BYTES }));
}
