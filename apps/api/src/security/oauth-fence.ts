import { BadRequestException } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
type Provider = 'gmail' | 'calendar';
export async function lockOAuthUser(
  tx: Prisma.TransactionClient,
  userId: string,
) {
  await tx.$queryRaw`SELECT id FROM "User" WHERE id=${userId} FOR UPDATE`;
  const user = await tx.user.findUnique({
    where: { id: userId },
    select: { isActive: true },
  });
  if (!user?.isActive)
    throw new BadRequestException('Authorization superseded or user inactive');
}
export async function oauthEpoch(
  tx: Prisma.TransactionClient,
  userId: string,
  provider: Provider,
) {
  const row = await tx.integrationFence.findUnique({
    where: { userId_provider: { userId, provider } },
    select: { epoch: true },
  });
  return row?.epoch ?? 0;
}
export async function verifyOAuthEpoch(
  tx: Prisma.TransactionClient,
  userId: string,
  provider: Provider,
  epoch: number,
) {
  await lockOAuthUser(tx, userId);
  if ((await oauthEpoch(tx, userId, provider)) !== epoch)
    throw new BadRequestException(
      'Authorization superseded; start a new connection',
    );
}
export async function invalidateOAuth(
  tx: Prisma.TransactionClient,
  userId: string,
  provider: Provider,
) {
  await tx.integrationFence.upsert({
    where: { userId_provider: { userId, provider } },
    create: { userId, provider, epoch: 1 },
    update: { epoch: { increment: 1 } },
  });
  if (provider === 'gmail')
    await tx.gmailOAuthState.deleteMany({ where: { userId } });
  else await tx.calendarOAuthState.deleteMany({ where: { userId } });
}
