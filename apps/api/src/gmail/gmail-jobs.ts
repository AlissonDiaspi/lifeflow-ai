import type { Prisma } from '../../generated/prisma/client';
import { ANALYSIS_VERSION } from './gmail-analysis.contract';
export async function enqueueGmailJob(
  tx: Prisma.TransactionClient,
  messageId: string,
  contentHash: string,
  kind = 'ANALYZE',
  version = ANALYSIS_VERSION,
) {
  const current = await tx.$queryRaw<
    { contentHash: string | null }[]
  >`SELECT "contentHash" FROM "GmailMessage" WHERE id=${messageId} FOR UPDATE`;
  if (!current.length || current[0].contentHash !== contentHash) return null;
  const old = await tx.gmailWorkJob.findUnique({
    where: { messageId_kind: { messageId, kind } },
  });
  if (old?.contentHash === contentHash && old.version === version) return old;
  return tx.gmailWorkJob.upsert({
    where: { messageId_kind: { messageId, kind } },
    create: { messageId, kind, contentHash, version },
    update: {
      contentHash,
      version,
      status: 'PENDING',
      attempts: 0,
      ownerId: null,
      leaseExpiresAt: null,
      availableAt: new Date(),
      lastError: null,
    },
  });
}
