import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { buildOpenApiDocument } from "./document";

/** Writes backend/api/openapi.json: the only artifact the frontend consumes from the backend. */
export const OPENAPI_PATH = join(__dirname, "../../openapi.json");

if (require.main === module) {
  writeFileSync(OPENAPI_PATH, `${JSON.stringify(buildOpenApiDocument(), null, 2)}\n`);
  console.log(`wrote ${OPENAPI_PATH}`);
}
