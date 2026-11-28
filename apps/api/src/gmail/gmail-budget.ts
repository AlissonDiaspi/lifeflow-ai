import type { PrismaService } from '../prisma/prisma.service';
export async function reserveGmailCall(
  prisma: PrismaService,
  accountId: string,
  limit = 20,
) {
  const day = new Date().toISOString().slice(0, 10);
  const maximum =
    Number.isInteger(limit) && limit >= 0 ? Math.min(limit, 1000) : 0;
  return prisma.$transaction(async (tx) => {
    const account = await tx.gmailAccount.findFirst({
      where: { id: accountId, isActive: true },
      select: { userId: true },
    });
    if (!account) return false;
    const locked = await tx.$queryRaw<
      { id: string }[]
    >`SELECT id FROM "User" WHERE id=${account.userId} AND "isActive" FOR UPDATE`;
    if (!locked.length) return false;
    const consumed = await tx.gmailAiUsage.aggregate({
      where: { day, gmailAccount: { userId: account.userId } },
      _sum: { reservedCalls: true },
    });
    if ((consumed._sum.reservedCalls ?? 0) >= maximum) return false;
    const usage = await tx.gmailAiUsage.upsert({
      where: { gmailAccountId_day: { gmailAccountId: accountId, day } },
      create: { gmailAccountId: accountId, day },
      update: {},
    });
    const changed = await tx.gmailAiUsage.updateMany({
      where: { id: usage.id, reservedCalls: { lt: maximum } },
      data: { reservedCalls: { increment: 1 } },
    });
    return changed.count === 1;
  });
}
