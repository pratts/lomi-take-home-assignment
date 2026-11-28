import { readFile } from "node:fs/promises";
import { basename, join, resolve } from "node:path";
import { Injectable, Logger } from "@nestjs/common";
import { RuntimeConfig } from "../config/runtime-config";
import { PrismaService } from "../prisma/prisma.service";
import { DocumentIngestService } from "./document-ingest.service";

interface ManifestDocument {
  id: string;
  type: string;
  title: string;
  versions: Array<{ version: number; file: string }>;
}

/** Seeds version 1 of each fixture document through the normal ingest path. Idempotent. */
@Injectable()
export class FixtureSeeder {
  private readonly logger = new Logger(FixtureSeeder.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly ingest: DocumentIngestService,
    private readonly config: RuntimeConfig,
  ) {}

  async run(): Promise<{ seeded: string[]; skipped: string[] }> {
    const dir = resolve(this.config.fixturesDir);
    const manifest: ManifestDocument[] = JSON.parse(await readFile(join(dir, "documents.json"), "utf8"));
    const seeded: string[] = [];
    const skipped: string[] = [];
    for (const doc of manifest) {
      const v1 = doc.versions.find((v) => v.version === 1);
      if (!v1) continue;
      if (await this.prisma.document.findUnique({ where: { id: doc.id }, select: { id: true } })) {
        skipped.push(doc.id);
        continue;
      }
      await this.ingest.ingestNewDocument({ id: doc.id, type: doc.type, title: doc.title, filename: basename(v1.file), data: await readFile(join(dir, v1.file)) });
      seeded.push(doc.id);
    }
    this.logger.log(`fixtures: seeded ${seeded.length}, skipped ${skipped.length}`);
    return { seeded, skipped };
  }
}
