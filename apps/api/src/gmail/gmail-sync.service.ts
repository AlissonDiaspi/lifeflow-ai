
import {
  BadGatewayException,
  ConflictException,
  Injectable,
} from '@nestjs/common';

import { PrismaService } from '../prisma/prisma.service';
import { GmailReaderService } from './gmail-reader.service';
import { GmailNormalizerService } from './gmail-normalizer.service';

const LOCK_DURATION_MS = 5 * 60 * 1000;
const MAX_MESSAGES = 100;

@Injectable()
export class GmailSyncService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reader: GmailReaderService,
    private readonly normalizer: GmailNormalizerService,
  ) {}

  async sync(
    userId: string,
    accountId: string,
    limit = 20,
  ) {
    if (
      !Number.isInteger(limit) ||
      limit < 1 ||
      limit > MAX_MESSAGES
    ) {
      throw new ConflictException(
        'Sync limit must be between 1 and 100',
      );
    }

    // Verifica a propriedade da conta antes de
    // criar ou modificar qualquer estado.
    const account = await this.prisma.gmailAccount.findFirst({
      where: {
        id: accountId,
        userId,
        isActive: true,
      },
      select: {
        id: true,
      },
    });

    if (!account) {
      throw new ConflictException(
        'Gmail account is not available',
      );
    }

    // Garante a existência do estado de sincronização.
    await this.prisma.gmailSyncState.upsert({
      where: {
        gmailAccountId: accountId,
      },
      create: {
        gmailAccountId: accountId,
      },
      update: {},
    });

    const now = new Date();

    // Aquisição atômica do lock.
    const acquired = await this.prisma.gmailSyncState.updateMany({
      where: {
        gmailAccountId: accountId,
        OR: [
          { status: { not: 'RUNNING' } },
          { lockExpiresAt: { lt: now } },
        ],
      },
      data: {
        status: 'RUNNING',
        lastSyncStartedAt: now,
        lastError: null,
        lockExpiresAt: new Date(
          now.getTime() + LOCK_DURATION_MS,
        ),
      },
    });

    if (acquired.count !== 1) {
      throw new ConflictException(
        'A Gmail synchronization is already running',
      );
    }

    let processed = 0;
    let pageToken: string | undefined;

    const touchedThreads = new Set<string>();

    try {
      while (processed < limit) {
        const remaining = limit - processed;

        const page = await this.reader.listMessages(
          userId,
          accountId,
          Math.min(remaining, 100),
          pageToken,
        );

        if (page.messages.length === 0) {
          break;
        }

        for (const item of page.messages) {
          if (!item.id) continue;

          const detail = await this.reader.getRawMessage(
            userId,
            accountId,
            item.id,
          );

          const normalized = this.normalizer.normalize(detail);

          const thread = await this.prisma.gmailThread.upsert({
            where: {
              gmailAccountId_gmailThreadId: {
                gmailAccountId: accountId,
                gmailThreadId: normalized.gmailThreadId,
              },
            },
            create: {
              gmailAccountId: accountId,
              gmailThreadId: normalized.gmailThreadId,
              subject: normalized.subject,
              snippet: normalized.snippet,
              lastMessageAt: normalized.receivedAt,
            },
            update: {
              subject: normalized.subject,
              snippet: normalized.snippet,
            },
          });

          const {
            gmailThreadId: _gmailThreadId,
            ...messageData
          } = normalized;

          await this.prisma.gmailMessage.upsert({
            where: {
              gmailAccountId_gmailMessageId: {
                gmailAccountId: accountId,
                gmailMessageId: normalized.gmailMessageId,
              },
            },
            create: {
              ...messageData,
              gmailAccountId: accountId,
              gmailThreadId: thread.id,
            },
            update: {
              ...messageData,
              gmailThreadId: thread.id,
            },
          });

          touchedThreads.add(thread.id);
          processed++;
        }

        if (!page.nextPageToken) {
          break;
        }

        pageToken = page.nextPageToken;
      }

      // Recalcula os dados das threads afetadas
      // usando as mensagens realmente persistidas.
      for (const threadId of touchedThreads) {
        const [count, unreadCount, latest] =
          await Promise.all([
            this.prisma.gmailMessage.count({
              where: { gmailThreadId: threadId },
            }),
            this.prisma.gmailMessage.count({
              where: {
                gmailThreadId: threadId,
                isUnread: true,
              },
            }),
            this.prisma.gmailMessage.findFirst({
              where: { gmailThreadId: threadId },
              orderBy: [
                { receivedAt: 'desc' },
                { createdAt: 'desc' },
              ],
              select: {
                subject: true,
                snippet: true,
                receivedAt: true,
              },
            }),
          ]);

        await this.prisma.gmailThread.update({
          where: { id: threadId },
          data: {
            messageCount: count,
            isUnread: unreadCount > 0,
            lastMessageAt: latest?.receivedAt ?? null,
            subject: latest?.subject ?? null,
            snippet: latest?.snippet ?? null,
          },
        });
      }

      const completedAt = new Date();

      await this.prisma.gmailSyncState.update({
        where: { gmailAccountId: accountId },
        data: {
          status: 'COMPLETED',
          lastSyncCompletedAt: completedAt,
          lastSuccessfulSyncAt: completedAt,
          lastSyncMessageCount: processed,
          totalMessagesSynced: {
            increment: processed,
          },
          lockExpiresAt: null,
          lastError: null,
        },
      });

      return {
        success: true,
        accountId,
        processed,
        threadsUpdated: touchedThreads.size,
        completedAt,
      };
    } catch {
      await this.prisma.gmailSyncState.update({
        where: { gmailAccountId: accountId },
        data: {
          status: 'FAILED',
          lastSyncCompletedAt: new Date(),
          lastError: 'Gmail synchronization failed',
          lockExpiresAt: null,
        },
      });

      throw new BadGatewayException(
        'Unable to synchronize Gmail messages',
      );
    }
  }

  async getStatus(userId: string, accountId: string) {
    const account = await this.prisma.gmailAccount.findFirst({
      where: {
        id: accountId,
        userId,
        isActive: true,
      },
      select: { id: true },
    });

    if (!account) {
      throw new ConflictException(
        'Gmail account is not available',
      );
    }

    return this.prisma.gmailSyncState.findUnique({
      where: { gmailAccountId: accountId },
      select: {
        status: true,
        lastSyncStartedAt: true,
        lastSyncCompletedAt: true,
        lastSuccessfulSyncAt: true,
        lastSyncMessageCount: true,
        totalMessagesSynced: true,
        lastError: true,
      },
    });
  }
}
