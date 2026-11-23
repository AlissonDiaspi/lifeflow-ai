
import {
  BadGatewayException,
  ConflictException,
  Injectable,
  Logger,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';

import { PrismaService } from '../prisma/prisma.service';
import { GmailReaderService } from './gmail-reader.service';
import { GmailNormalizerService } from './gmail-normalizer.service';

const MAX_BATCH_SIZE = 100;
const LOCK_DURATION_MS = 5 * 60 * 1000;

@Injectable()
export class GmailBootstrapService {
  private readonly logger = new Logger(
    GmailBootstrapService.name,
  );

  constructor(
    private readonly prisma: PrismaService,
    private readonly reader: GmailReaderService,
    private readonly normalizer: GmailNormalizerService,
  ) {}

  async run(
    userId: string,
    accountId: string,
    batchSize = 50,
  ) {
    if (
      !Number.isInteger(batchSize) ||
      batchSize < 1 ||
      batchSize > MAX_BATCH_SIZE
    ) {
      throw new ConflictException(
        'Batch size must be between 1 and 100',
      );
    }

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

    await this.prisma.gmailSyncState.upsert({
      where: { gmailAccountId: accountId },
      create: { gmailAccountId: accountId },
      update: {},
    });

    const ownerId = randomUUID();
    const now = new Date();

    const acquired = await this.prisma.gmailSyncState.updateMany({
      where: {
        gmailAccountId: accountId,
        OR: [
          { status: { not: 'RUNNING' } },
          { lockExpiresAt: { lte: now } },
        ],
      },
      data: {
        status: 'RUNNING',
        lockOwnerId: ownerId,
        lockExpiresAt: new Date(
          now.getTime() + LOCK_DURATION_MS,
        ),
        lastSyncStartedAt: now,
        lastError: null,
      },
    });

    if (acquired.count !== 1) {
      throw new ConflictException(
        'A Gmail synchronization is already running',
      );
    }

    try {
      return await this.processBatch(
        userId,
        accountId,
        batchSize,
        ownerId,
      );
    } catch (error) {
      this.logger.error(
        'Gmail bootstrap batch failed',
        error instanceof Error ? error.stack : undefined,
      );

      await this.prisma.gmailSyncState.updateMany({
        where: {
          gmailAccountId: accountId,
          lockOwnerId: ownerId,
        },
        data: {
          status: 'FAILED',
          lockOwnerId: null,
          lockExpiresAt: null,
          lastSyncCompletedAt: new Date(),
          lastError: 'Gmail bootstrap batch failed',
        },
      });

      if (error instanceof ConflictException) {
        throw error;
      }

      throw new BadGatewayException(
        'Unable to import Gmail messages',
      );
    }
  }

  private async assertLock(
    accountId: string,
    ownerId: string,
  ) {
    const now = new Date();

    const renewed = await this.prisma.gmailSyncState.updateMany({
      where: {
        gmailAccountId: accountId,
        lockOwnerId: ownerId,
        status: 'RUNNING',
        lockExpiresAt: { gt: now },
      },
      data: {
        lockExpiresAt: new Date(
          now.getTime() + LOCK_DURATION_MS,
        ),
      },
    });

    if (renewed.count !== 1) {
      throw new ConflictException(
        'Gmail bootstrap lock was lost',
      );
    }
  }

  private async processBatch(
    userId: string,
    accountId: string,
    batchSize: number,
    ownerId: string,
  ) {
    let state =
      await this.prisma.gmailSyncState.findUniqueOrThrow({
        where: { gmailAccountId: accountId },
      });

    if (
      state.bootstrapStatus === 'COMPLETED' ||
      state.bootstrapStatus === 'AWAITING_RECONCILIATION'
    ) {
      await this.releaseLock(accountId, ownerId, 0);

      return {
        success: true,
        phase: state.bootstrapStatus,
        processed: 0,
        threadsUpdated: 0,
        hasMore: false,
        bootstrapStatus: state.bootstrapStatus,
        message:
          state.bootstrapStatus === 'COMPLETED'
            ? 'Initial Gmail synchronization is completed'
            : 'Gmail history reconciliation is required',
      };
    }

    if (state.bootstrapStatus === 'NOT_STARTED') {
      const profile = await this.reader.getMailboxProfile(
        userId,
        accountId,
      );

      if (!profile.historyId) {
        throw new Error(
          'Gmail mailbox did not provide a historyId',
        );
      }

      const updated = await this.prisma.gmailSyncState.updateMany({
        where: {
          gmailAccountId: accountId,
          lockOwnerId: ownerId,
          status: 'RUNNING',
          lockExpiresAt: { gt: new Date() },
          bootstrapStatus: 'NOT_STARTED',
        },
        data: {
          bootstrapStatus: 'IN_PROGRESS',
          bootstrapHistoryId: profile.historyId,
          bootstrapPageToken: null,
          bootstrapStartedAt: new Date(),
          bootstrapCompletedAt: null,
          lastHistoryId: null,
        },
      });

      if (updated.count !== 1) {
        throw new ConflictException(
          'Unable to initialize Gmail bootstrap',
        );
      }

      state =
        await this.prisma.gmailSyncState.findUniqueOrThrow({
          where: { gmailAccountId: accountId },
        });
    }

    if (
      state.bootstrapStatus !== 'IN_PROGRESS' ||
      !state.bootstrapHistoryId
    ) {
      throw new ConflictException(
        'Invalid Gmail bootstrap state',
      );
    }

    await this.assertLock(accountId, ownerId);

    const page = await this.reader.listMessages(
      userId,
      accountId,
      batchSize,
      state.bootstrapPageToken ?? undefined,
    );

    const touchedThreads = new Set<string>();
    let processed = 0;

    for (const item of page.messages) {
      if (!item.id) continue;

      await this.assertLock(accountId, ownerId);

      const raw = await this.reader.getRawMessage(
        userId,
        accountId,
        item.id,
      );

      const normalized = this.normalizer.normalize(raw);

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
        update: {},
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

    for (const threadId of touchedThreads) {
      await this.assertLock(accountId, ownerId);

      const where = {
        gmailAccountId: accountId,
        gmailThreadId: threadId,
      };

      const [count, unreadCount, latest] =
        await Promise.all([
          this.prisma.gmailMessage.count({
            where,
          }),
          this.prisma.gmailMessage.count({
            where: {
              ...where,
              isUnread: true,
            },
          }),
          this.prisma.gmailMessage.findFirst({
            where,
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
          subject: latest?.subject ?? null,
          snippet: latest?.snippet ?? null,
          lastMessageAt: latest?.receivedAt ?? null,
        },
      });
    }

    await this.assertLock(accountId, ownerId);

    const hasMore = Boolean(page.nextPageToken);
    const completedAt = new Date();

    const nextBootstrapStatus = hasMore
      ? 'IN_PROGRESS'
      : 'AWAITING_RECONCILIATION';

    const saved = await this.prisma.gmailSyncState.updateMany({
      where: {
        gmailAccountId: accountId,
        lockOwnerId: ownerId,
        status: 'RUNNING',
        lockExpiresAt: { gt: completedAt },
        bootstrapStatus: 'IN_PROGRESS',
      },
      data: {
        status: 'COMPLETED',
        bootstrapStatus: nextBootstrapStatus,
        bootstrapPageToken:
          page.nextPageToken ?? null,
        bootstrapCompletedAt: null,
        lastSyncCompletedAt: completedAt,
        lastSuccessfulSyncAt: completedAt,
        lastSyncMessageCount: processed,
        totalMessagesSynced: {
          increment: processed,
        },
        lockOwnerId: null,
        lockExpiresAt: null,
        lastError: null,
      },
    });

    if (saved.count !== 1) {
      throw new ConflictException(
        'Unable to save Gmail bootstrap checkpoint',
      );
    }

    return {
      success: true,
      phase: hasMore
        ? 'IMPORTING'
        : 'AWAITING_RECONCILIATION',
      processed,
      threadsUpdated: touchedThreads.size,
      hasMore,
      bootstrapStatus: nextBootstrapStatus,
      completedAt,
    };
  }

  private async releaseLock(
    accountId: string,
    ownerId: string,
    processed: number,
  ) {
    const updated = await this.prisma.gmailSyncState.updateMany({
      where: {
        gmailAccountId: accountId,
        lockOwnerId: ownerId,
        status: 'RUNNING',
        lockExpiresAt: { gt: new Date() },
      },
      data: {
        status: 'COMPLETED',
        lockOwnerId: null,
        lockExpiresAt: null,
        lastSyncCompletedAt: new Date(),
        lastSyncMessageCount: processed,
      },
    });

    if (updated.count !== 1) {
      throw new ConflictException(
        'Gmail bootstrap lock was lost',
      );
    }
  }
}
