import type { PrismaClient } from "@app/db";

/** Empties every table in FK-safe order. */
export async function resetDb(prisma: PrismaClient): Promise<void> {
  await prisma.review.deleteMany();
  await prisma.extractedValue.deleteMany();
  await prisma.extractionRun.deleteMany();
  await prisma.extractionJob.deleteMany();
  await prisma.document.updateMany({ data: { liveVersionId: null, latestVersionId: null } });
  await prisma.documentVersion.deleteMany();
  await prisma.document.deleteMany();
  await prisma.auditLog.deleteMany();
  await prisma.refreshToken.deleteMany();
  await prisma.user.deleteMany();
}
