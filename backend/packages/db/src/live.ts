import type { Prisma } from "@prisma/client";

/**
 * Makes `versionId` the document's live version if it is the latest version and every one of its
 * values has been reviewed (a review can be a carried-over one). A newer live version is never
 * replaced by an older one. Returns whether the version is live afterwards.
 *
 * Shared by the API (when a reviewer finishes a version) and the worker (when every value of a
 * new version carries over), so the rule exists once. Call it inside the transaction that wrote
 * the reviews, after locking the version row.
 */
export async function markLiveIfFullyReviewed(tx: Prisma.TransactionClient, versionId: string): Promise<boolean> {
  const version = await tx.documentVersion.findUniqueOrThrow({ where: { id: versionId }, include: { document: true } });
  const doc = version.document;
  if (doc.liveVersionId === version.id) return true;
  if (doc.latestVersionId !== version.id) return false;

  const total = await tx.extractedValue.count({ where: { versionId } });
  if (total === 0) return false; // nothing extracted is not "fully reviewed"
  if ((await tx.extractedValue.count({ where: { versionId, reviews: { none: {} } } })) > 0) return false;

  const live = doc.liveVersionId ? await tx.documentVersion.findUnique({ where: { id: doc.liveVersionId }, select: { versionNo: true } }) : null;
  if (live && live.versionNo > version.versionNo) return false;
  await tx.document.update({ where: { id: doc.id }, data: { liveVersionId: version.id } });
  return true;
}
