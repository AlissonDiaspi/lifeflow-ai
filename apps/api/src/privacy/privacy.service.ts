import {
  Injectable,
  UnauthorizedException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import * as argon2 from 'argon2';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { DocumentStorage } from '../documents/documents-storage';
import { GoogleGrantRevoker } from './google-grant-revoker';
import { DeleteAccountDto } from './privacy.dto';
import { ConfigService } from '@nestjs/config';
@Injectable()
export class PrivacyService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: DocumentStorage,
    private readonly revoker: GoogleGrantRevoker,
    private readonly config: ConfigService,
  ) {}
  sessions(userId: string) {
    return this.prisma.session.findMany({
      where: { userId, revokedAt: null, expiresAt: { gt: new Date() } },
      select: { id: true, createdAt: true, expiresAt: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 10,
    });
  }
  async revokeSession(userId: string, id: string) {
    const session = await this.prisma.session.findFirst({
      where: { id, userId },
      select: { id: true },
    });
    if (!session) throw new NotFoundException('Session not found');
    await this.prisma.session.updateMany({
      where: { id, userId },
      data: { revokedAt: new Date() },
    });
    return { revoked: true };
  }
  async requestDeletion(userId: string, dto: DeleteAccountDto) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, isActive: true },
    });
    if (
      !user ||
      dto.confirmation !== 'DELETE_MY_ACCOUNT' ||
      !(await argon2.verify(user.passwordHash, dto.password))
    )
      throw new UnauthorizedException('Reauthentication failed');
    return this.prisma.$transaction(async (tx) => {
      const active = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM "User" WHERE id=${userId} AND "isActive" FOR UPDATE`;
      if (!active.length) throw new UnauthorizedException();
      if (
        (await tx.chatExecution.count({
          where: { userId, status: 'RUNNING', deadlineAt: { gt: new Date() } },
        })) ||
        (await tx.calendarMutation.count({
          where: { userId, status: { in: ['SENDING', 'UNKNOWN'] } },
        })) ||
        (await tx.gmailReplyDraft.count({
          where: {
            gmailAccount: { userId },
            status: { in: ['SENDING', 'UNKNOWN', 'SEND_UNKNOWN'] },
          },
        })) ||
        (await tx.toolApproval.count({
          where: { conversation: { userId }, status: 'PROCESSING' },
        }))
      )
        throw new ConflictException(
          'Finish or reconcile in-flight operations before deleting the account',
        );
      const id = randomUUID();
      await tx.user.update({
        where: { id: userId },
        data: { isActive: false },
      });
      await tx.session.updateMany({
        where: { userId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await tx.gmailAccount.updateMany({
        where: { userId },
        data: { isActive: false },
      });
      await tx.calendarAccount.updateMany({
        where: { userId },
        data: { isActive: false },
      });
      await tx.automationRule.updateMany({
        where: { userId },
        data: { enabled: false },
      });
      await tx.document.updateMany({
        where: { userId },
        data: { deletedAt: new Date() },
      });
      await tx.toolApproval.updateMany({
        where: { conversation: { userId }, status: 'PENDING' },
        data: {
          status: 'REJECTED',
          decisionApproved: false,
          decidedAt: new Date(),
        },
      });
      await tx.accountDeletion.create({
        data: { id, userId, availableAt: new Date(Date.now() + 180000) },
      });
      return {
        accepted: true,
        deletionRequestId: id,
        accessRevoked: true,
        minimumDrainSeconds: 180,
        deletionStatus: 'PENDING',
        externalEmailsOrEventsDeleted: false,
      };
    });
  }
  async processOne(onlyId?: string) {
    const owner = randomUUID(),
      scope = onlyId ? Prisma.sql`AND id=${onlyId}` : Prisma.empty;
    await this.prisma
      .$executeRaw`UPDATE "AccountDeletion" SET status=CASE WHEN attempts>=4 THEN 'FAILED' ELSE 'PENDING' END,
      attempts=attempts+1,"leaseOwner"=NULL,"leaseUntil"=NULL,"lastError"='LEASE_EXPIRED' WHERE status='RUNNING' AND "leaseUntil"<NOW() ${scope}`;
    const [job] = await this.prisma.$queryRaw<
      {
        id: string;
        userId: string;
        attempts: number;
        remoteRevocation: string;
      }[]
    >`
      UPDATE "AccountDeletion" SET status='RUNNING',"leaseOwner"=${owner},"leaseUntil"=NOW()+INTERVAL '60 seconds'
      WHERE id=(SELECT id FROM "AccountDeletion" WHERE status='PENDING' AND attempts<5 AND "availableAt"<=NOW() ${scope} ORDER BY "createdAt",id FOR UPDATE SKIP LOCKED LIMIT 1)
      RETURNING id,"userId",attempts,"remoteRevocation"`;
    if (!job) return false;
    const pending = async () =>
      this.prisma.accountDeletion.updateMany({
        where: { id: job.id, leaseOwner: owner, status: 'RUNNING' },
        data: {
          status: 'PENDING',
          leaseOwner: null,
          leaseUntil: null,
          availableAt: new Date(),
        },
      });
    try {
      // Only revoked/deactivated accounts of this explicit deletion request are eligible.
      const account = await this.prisma.user.findFirst({
        where: { id: job.userId },
        select: { isActive: true },
      });
      if (account?.isActive) throw new Error('DELETION_ACCOUNT_ACTIVE');
      const gmail = await this.prisma.gmailAccount.findMany({
        where: {
          userId: job.userId,
          OR: [
            { accessTokenEncrypted: { not: '' } },
            { refreshTokenEncrypted: { not: null } },
          ],
        },
        take: 4,
        select: {
          id: true,
          googleAccountId: true,
          refreshTokenEncrypted: true,
          accessTokenEncrypted: true,
        },
      });
      const calendar = await this.prisma.calendarAccount.findMany({
        where: {
          userId: job.userId,
          OR: [
            { accessTokenEncrypted: { not: '' } },
            { refreshTokenEncrypted: { not: '' } },
          ],
        },
        take: Math.max(0, 4 - gmail.length),
        select: {
          id: true,
          googleAccountId: true,
          refreshTokenEncrypted: true,
          accessTokenEncrypted: true,
        },
      });
      let unconfirmed = job.remoteRevocation === 'NOT_CONFIRMED';
      const grants = new Map(
        [...gmail, ...calendar].map((token) => [token.googleAccountId, token]),
      );
      for (const token of grants.values()) {
        const confirmed = await this.revoker.revoke(
          token.refreshTokenEncrypted || token.accessTokenEncrypted,
        );
        unconfirmed ||= !confirmed;
        await this.prisma.gmailAccount.updateMany({
          where: { googleAccountId: token.googleAccountId, userId: job.userId },
          data: { accessTokenEncrypted: '', refreshTokenEncrypted: null },
        });
        await this.prisma.calendarAccount.updateMany({
          where: { googleAccountId: token.googleAccountId, userId: job.userId },
          data: { accessTokenEncrypted: '', refreshTokenEncrypted: '' },
        });
      }
      await this.prisma.accountDeletion.updateMany({
        where: { id: job.id, leaseOwner: owner },
        data: { remoteRevocation: unconfirmed ? 'NOT_CONFIRMED' : 'COMPLETED' },
      });
      if (gmail.length + calendar.length) {
        await pending();
        return true;
      }
      const revisions = await this.prisma.documentRevision.findMany({
        where: { document: { userId: job.userId } },
        select: { id: true, storageKey: true },
        take: 20,
      });
      for (const revision of revisions) {
        await this.storage.remove(revision.storageKey);
        await this.prisma.documentRevision.deleteMany({
          where: { id: revision.id, document: { userId: job.userId } },
        });
      }
      if (revisions.length) {
        await pending();
        return true;
      }
      await this.prisma.$transaction(
        async (tx) => {
          const claim = await tx.$queryRaw<
            { id: string }[]
          >`SELECT id FROM "AccountDeletion" WHERE id=${job.id} AND "leaseOwner"=${owner} AND "leaseUntil">NOW() AND status='RUNNING' FOR UPDATE`;
          if (!claim.length) throw new Error('DELETION_LEASE_LOST');
          // LangGraph owns these three content tables; IDs are selected through the owned conversations.
          const namespace = this.config.get<string>(
            'LANGGRAPH_SCHEMA',
            'langgraph',
          );
          if (!/^[a-z_][a-z0-9_]{0,62}$/.test(namespace))
            throw new Error('DELETION_SCHEMA_INVALID');
          for (const table of [
            'checkpoint_writes',
            'checkpoint_blobs',
            'checkpoints',
          ]) {
            const [exists] = await tx.$queryRaw<
              { present: string | null }[]
            >`SELECT to_regclass(${namespace + '.' + table})::text AS present`;
            if (exists.present)
              await tx.$executeRaw(
                Prisma.sql`DELETE FROM ${Prisma.raw(namespace + '.' + table)} WHERE thread_id IN (SELECT id FROM "Conversation" WHERE "userId"=${job.userId})`,
              );
          }
          await tx.gmailOAuthState.deleteMany({
            where: { userId: job.userId },
          });
          await tx.calendarOAuthState.deleteMany({
            where: { userId: job.userId },
          });
          // Break self-referential task constraints before the user cascade.
          await tx.task.updateMany({
            where: { userId: job.userId },
            data: { parentId: null },
          });
          await tx.user.deleteMany({
            where: { id: job.userId, isActive: false },
          });
          await tx.accountDeletion.update({
            where: { id: job.id },
            data: {
              status: 'COMPLETED',
              completedAt: new Date(),
              leaseOwner: null,
              leaseUntil: null,
              lastError: null,
            },
          });
        },
        { timeout: 20000 },
      );
      return true;
    } catch {
      await this.prisma.accountDeletion.updateMany({
        where: { id: job.id, leaseOwner: owner, status: 'RUNNING' },
        data: {
          status: job.attempts >= 4 ? 'FAILED' : 'PENDING',
          attempts: { increment: 1 },
          availableAt: new Date(
            Date.now() + Math.min(60000, 2000 * 2 ** job.attempts),
          ),
          leaseOwner: null,
          leaseUntil: null,
          lastError: 'DELETION_INCOMPLETE',
        },
      });
      return true;
    }
  }
}
