import { UnauthorizedException } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
export async function assertCapabilitySession(
  prisma: PrismaService,
  context: object,
) {
  const claim = context as { sessionId?: unknown; userId?: unknown };
  // HTTP-issued capabilities are session-bound. Trusted service evaluations have no browser session.
  if (claim.sessionId !== undefined) {
    if (
      typeof claim.sessionId !== 'string' ||
      typeof claim.userId !== 'string' ||
      !(await prisma.session.findFirst({
        where: {
          id: claim.sessionId,
          userId: claim.userId,
          revokedAt: null,
          expiresAt: { gt: new Date() },
          user: { isActive: true },
        },
        select: { id: true },
      }))
    )
      throw new UnauthorizedException('Capability session revoked');
  }
}
