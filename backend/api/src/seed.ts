import "reflect-metadata";
import { NestFactory } from "@nestjs/core";
import { AppModule } from "./app.module";
import { FixtureSeeder } from "./documents/fixture-seeder";

/** CLI: seeds version 1 of each fixture document (idempotent). Run after migrations. */
async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: ["error", "warn", "log"] });
  try {
    const { seeded, skipped } = await app.get(FixtureSeeder).run();
    console.log(`Fixtures seeded: [${seeded.join(", ")}] skipped: [${skipped.join(", ")}]`);
  } finally {
    await app.close();
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
