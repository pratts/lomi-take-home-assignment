import { Injectable, NotFoundException } from "@nestjs/common";
import type { DocumentDetail, DocumentSummary, Progress, ValueView, VersionSummary } from "@app/contracts";
import type { Document, DocumentVersion } from "@app/db";
import { PrismaService } from "../prisma/prisma.service";
import { ProgressService } from "./progress.service";
import { fieldOrder, toValueView, toVersionSummary, valueInclude, type ValueWithReviews } from "./views";

type DocWithVersions = Document & { versions: DocumentVersion[]; liveVersion: DocumentVersion | null };

/** Read side: turns rows into the views the API returns. Never writes. */
@Injectable()
export class DocumentQueries {
  constructor(
    private readonly prisma: PrismaService,
    private readonly progress: ProgressService,
  ) {}

  async list(limit: number, offset: number): Promise<{ items: DocumentSummary[]; total: number; limit: number; offset: number }> {
    const [total, docs] = await Promise.all([
      this.prisma.document.count(),
      this.prisma.document.findMany({
        orderBy: [{ createdAt: "desc" }, { id: "asc" }],
        skip: offset,
        take: limit,
        include: { versions: { orderBy: { versionNo: "desc" }, take: 1 }, liveVersion: true },
      }),
    ]);
    const current = docs.map((d) => this.currentOf(d));
    const progress = await this.progress.forVersions(current.flatMap((v) => (v ? [v] : [])));
    return { items: docs.map((d, i) => this.summary(d, current[i], progress)), total, limit, offset };
  }

  async detail(documentId: string): Promise<DocumentDetail> {
    const doc = await this.findDocument(documentId);
    const current = this.currentOf(doc);
    const progress = await this.progress.forVersions(doc.versions);
    const values = current ? await this.valuesOf(current.id, doc.type) : [];
    return {
      ...this.summary(doc, current, progress),
      versions: doc.versions.map((v) => this.versionSummary(doc, v, progress)),
      values,
    };
  }

  async versions(documentId: string): Promise<VersionSummary[]> {
    const doc = await this.findDocument(documentId);
    const progress = await this.progress.forVersions(doc.versions);
    return doc.versions.map((v) => this.versionSummary(doc, v, progress));
  }

  async versionDetail(versionId: string): Promise<{ documentId: string; version: VersionSummary; values: ValueView[] }> {
    const version = await this.prisma.documentVersion.findUnique({ where: { id: versionId }, include: { document: { include: { liveVersion: true } } } });
    if (!version) throw new NotFoundException("Version not found");
    const progress = await this.progress.forVersion(version);
    const doc = version.document;
    return {
      documentId: doc.id,
      version: toVersionSummary(version, { isLive: doc.liveVersionId === version.id, isLatest: doc.latestVersionId === version.id, progress }),
      values: await this.valuesOf(version.id, doc.type),
    };
  }

  async versionText(versionId: string): Promise<{ versionId: string; text: string | null }> {
    const v = await this.prisma.documentVersion.findUnique({ where: { id: versionId }, select: { id: true, parsedText: true } });
    if (!v) throw new NotFoundException("Version not found");
    return { versionId: v.id, text: v.parsedText };
  }

  async progressOf(documentId: string, versionNo?: number): Promise<Progress> {
    const doc = await this.findDocument(documentId);
    const version = versionNo === undefined ? this.currentOf(doc) : doc.versions.find((v) => v.versionNo === versionNo);
    if (!version) throw new NotFoundException(versionNo === undefined ? "Document has no versions yet" : `Version ${versionNo} not found`);
    return this.progress.forVersion(version);
  }

  async valuesOf(versionId: string, documentType: string): Promise<ValueView[]> {
    const rows: ValueWithReviews[] = await this.prisma.extractedValue.findMany({ where: { versionId }, include: valueInclude });
    const order = fieldOrder(documentType);
    return rows.sort((a, b) => order(a.field) - order(b.field)).map((r) => toValueView(r, documentType));
  }

  private async findDocument(id: string): Promise<DocWithVersions> {
    const doc = await this.prisma.document.findUnique({ where: { id }, include: { versions: { orderBy: { versionNo: "desc" } }, liveVersion: true } });
    if (!doc) throw new NotFoundException("Document not found");
    return doc;
  }

  /** The version reviewers work on: the latest verified one, or failing that the newest upload. */
  private currentOf(doc: DocWithVersions): DocumentVersion | null {
    return doc.versions.find((v) => v.id === doc.latestVersionId) ?? doc.versions[0] ?? null;
  }

  private versionSummary(doc: DocWithVersions, v: DocumentVersion, progress: Map<string, Progress>): VersionSummary {
    return toVersionSummary(v, { isLive: doc.liveVersionId === v.id, isLatest: doc.latestVersionId === v.id, progress: progress.get(v.id)! });
  }

  private summary(doc: DocWithVersions, current: DocumentVersion | null, progress: Map<string, Progress>): DocumentSummary {
    return {
      id: doc.id,
      type: doc.type as DocumentSummary["type"],
      title: doc.title,
      createdAt: doc.createdAt.toISOString(),
      currentVersion: current ? this.versionSummary(doc, current, progress) : null,
      liveVersionNo: doc.liveVersion?.versionNo ?? null,
    };
  }
}
