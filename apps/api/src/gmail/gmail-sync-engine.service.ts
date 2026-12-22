import {
  BadGatewayException,
  ConflictException,
  Injectable,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import type { gmail_v1 } from 'googleapis';
import { Prisma, type GmailSyncState } from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { GmailReaderService } from './gmail-reader.service';
import { GmailNormalizerService } from './gmail-normalizer.service';
import { GmailApiError } from './gmail-api.error';
import { enqueueGmailJob } from './gmail-jobs';

type Tx = Prisma.TransactionClient;
type Message = ReturnType<GmailNormalizerService['normalize']>;
type Change = { id: string; message: Message | null };
type Lease = { userId: string; accountId: string; ownerId: string };
export type BatchResult = {
  success: true;
  accountId: string;
  phase: string;
  processed: number;
  threadsUpdated: number;
  hasMore: boolean;
  bootstrapStatus: string;
};
const LEASE_SECONDS = 300;
const MAX_RETRIES = 6;
const MAX_RECOVERIES = 3;
const emptyPage = {
  pendingMessageIds: [] as string[],
  pendingPageReady: false,
  pendingNextPageToken: null,
  pendingHistoryId: null,
};

@Injectable()
export class GmailSyncEngine {
  constructor(
    private readonly prisma: PrismaService,
    private readonly reader: GmailReaderService,
    private readonly normalizer: GmailNormalizerService,
  ) {}

  validateSize(size: number) {
    if (!Number.isInteger(size) || size < 1 || size > 100) {
      throw new ConflictException('Batch size must be between 1 and 100');
    }
  }

  async assertAccount(userId: string, accountId: string) {
    const account = await this.prisma.gmailAccount.findFirst({
      where: { id: accountId, userId, isActive: true },
      select: { id: true },
    });
    if (!account) throw new ConflictException('Gmail account is not available');
  }

  async enqueue(userId: string, accountId: string, batchSize = 50) {
    this.validateSize(batchSize);
    await this.assertAccount(userId, accountId);
    // One durable job per account. Explicit requests can retry a stopped job.
    await this.prisma.gmailSyncState.upsert({
      where: { gmailAccountId: accountId },
      create: {
        gmailAccountId: accountId,
        syncRequested: true,
        batchSize,
        nextRunAt: new Date(),
      },
      update: {
        syncRequested: true,
        batchSize,
        nextRunAt: new Date(),
        retryCount: 0,
        recoveryCount: 0,
      },
    });
    return { accepted: true, accountId, status: 'QUEUED' as const };
  }

  async getStatus(userId: string, accountId: string) {
    await this.assertAccount(userId, accountId);
    const state = await this.prisma.gmailSyncState.findUnique({
      where: { gmailAccountId: accountId },
    });
    if (!state) return null;
    // Do not expose page tokens, lease owners, credentials or message IDs.
    return {
      status: state.status,
      bootstrapStatus: state.bootstrapStatus,
      bootstrapStartedAt: state.bootstrapStartedAt,
      bootstrapCompletedAt: state.bootstrapCompletedAt,
      lastHistoryId: state.lastHistoryId,
      lastSyncStartedAt: state.lastSyncStartedAt,
      lastSyncCompletedAt: state.lastSyncCompletedAt,
      lastSuccessfulSyncAt: state.lastSuccessfulSyncAt,
      lastError: state.lastError,
      totalMessagesSynced: state.totalMessagesSynced,
      lastSyncMessageCount: state.lastSyncMessageCount,
      syncRequested: state.syncRequested,
      nextRunAt: state.nextRunAt,
      retryCount: state.retryCount,
      recoveryCount: state.recoveryCount,
      pendingMessages: state.pendingMessageIds.length,
      cleanupPending: state.cleanupPending,
    };
  }

  private async acquire(lease: Lease) {
    await this.prisma.gmailSyncState.upsert({
      where: { gmailAccountId: lease.accountId },
      create: { gmailAccountId: lease.accountId },
      update: {},
    });
    const count = await this.prisma.$executeRaw`
      UPDATE "GmailSyncState" s
      SET "status" = 'RUNNING', "lockOwnerId" = ${lease.ownerId},
          "lockExpiresAt" = clock_timestamp() + ${LEASE_SECONDS} * interval '1 second',
          "lastSyncStartedAt" = clock_timestamp(), "lastError" = NULL
      FROM "GmailAccount" a
      WHERE s."gmailAccountId" = ${lease.accountId} AND a.id = s."gmailAccountId"
        AND a."userId" = ${lease.userId} AND a."isActive" = true
        AND (s."lockExpiresAt" IS NULL OR s."lockExpiresAt" <= clock_timestamp())`;
    if (count !== 1)
      throw new ConflictException('A Gmail synchronization is already running');
  }

  private async renew(tx: Tx, lease: Lease) {
    const count = await tx.$executeRaw`
      UPDATE "GmailSyncState" s
      SET "lockExpiresAt" = clock_timestamp() + ${LEASE_SECONDS} * interval '1 second'
      FROM "GmailAccount" a
      WHERE s."gmailAccountId" = ${lease.accountId} AND s."lockOwnerId" = ${lease.ownerId}
        AND s.status = 'RUNNING' AND s."lockExpiresAt" > clock_timestamp()
        AND a.id = s."gmailAccountId" AND a."userId" = ${lease.userId} AND a."isActive" = true`;
    if (count !== 1)
      throw new ConflictException('Gmail synchronization lock was lost');
  }

  // The first UPDATE takes a PostgreSQL row lock until commit. A successor
  // cannot acquire the lease between the fence and the message/checkpoint writes.
  // There are never remote calls inside this transaction.
  async fenced<T>(lease: Lease, action: (tx: Tx) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(
      async (tx) => {
        await this.renew(tx, lease);
        const result = await action(tx);
        return result;
      },
      { timeout: 20_000, maxWait: 5_000 },
    );
  }

  private state(accountId: string) {
    return this.prisma.gmailSyncState.findUniqueOrThrow({
      where: { gmailAccountId: accountId },
    });
  }

  private async initialize(lease: Lease) {
    const profile = await this.reader.getMailboxProfile(
      lease.userId,
      lease.accountId,
    );
    if (!profile.historyId || !/^\d+$/.test(profile.historyId)) {
      throw new GmailApiError('INTERNAL');
    }
    await this.fenced(lease, (tx) =>
      tx.gmailSyncState.update({
        where: { gmailAccountId: lease.accountId },
        data: {
          ...emptyPage,
          bootstrapStatus: 'IN_PROGRESS',
          bootstrapHistoryId: profile.historyId,
          bootstrapPageToken: null,
          bootstrapStartedAt: new Date(),
          bootstrapCompletedAt: null,
          bootstrapGeneration: randomUUID(),
          cleanupPending: false,
          historyStartId: null,
          historyPageToken: null,
        },
      }),
    );
  }

  private historyIds(history: gmail_v1.Schema$History[]) {
    const ids = new Set<string>();
    for (const entry of history) {
      for (const message of [
        ...(entry.messages ?? []),
        ...(entry.messagesAdded ?? []).map((item) => item.message),
        ...(entry.messagesDeleted ?? []).map((item) => item.message),
        ...(entry.labelsAdded ?? []).map((item) => item.message),
        ...(entry.labelsRemoved ?? []).map((item) => item.message),
      ]) {
        if (message?.id) ids.add(message.id);
      }
    }
    return [...ids];
  }

  private async stagePage(lease: Lease, state: GmailSyncState, size: number) {
    let ids: string[];
    let next: string | null;
    let historyId: string | null = null;
    if (state.bootstrapStatus === 'IN_PROGRESS') {
      const page = await this.reader.listMessages(
        lease.userId,
        lease.accountId,
        size,
        state.bootstrapPageToken ?? undefined,
      );
      ids = [
        ...new Set(
          page.messages
            .map((item) => item.id)
            .filter((id): id is string => Boolean(id)),
        ),
      ];
      next = page.nextPageToken;
      if (next && next === state.bootstrapPageToken) {
        throw new GmailApiError('PAGE_TOKEN_INVALID');
      }
    } else {
      const start =
        state.historyStartId ??
        (state.bootstrapStatus === 'AWAITING_RECONCILIATION'
          ? state.bootstrapHistoryId
          : state.lastHistoryId);
      if (!start) throw new GmailApiError('CURSOR_EXPIRED');
      const page = await this.reader.listHistory(
        lease.userId,
        lease.accountId,
        start,
        state.historyPageToken ?? undefined,
      );
      ids = this.historyIds(page.history);
      next = page.nextPageToken;
      if (next && next === state.historyPageToken) {
        throw new GmailApiError('PAGE_TOKEN_INVALID');
      }
      historyId = page.historyId;
      if (
        !historyId ||
        !/^\d+$/.test(historyId) ||
        BigInt(historyId) < BigInt(start)
      ) {
        throw new GmailApiError('INTERNAL');
      }
      state.historyStartId = start;
    }
    await this.fenced(lease, (tx) =>
      tx.gmailSyncState.update({
        where: { gmailAccountId: lease.accountId },
        data: {
          pendingMessageIds: ids,
          pendingPageReady: true,
          pendingNextPageToken: next,
          pendingHistoryId: historyId,
          historyStartId: state.historyStartId,
        },
      }),
    );
  }

  private async readChanges(lease: Lease, ids: string[]) {
    const changes: Change[] = [];
    const deadline = Date.now() + 25_000;
    for (const id of ids) {
      if (changes.length && Date.now() >= deadline) break;
      await this.renew(this.prisma, lease);
      try {
        const raw = await this.reader.getRawMessage(
          lease.userId,
          lease.accountId,
          id,
        );
        if (raw.id !== id) throw new GmailApiError('INTERNAL');
        changes.push({ id, message: this.normalizer.normalize(raw) });
      } catch (error) {
        if (
          !(error instanceof GmailApiError) ||
          error.kind !== 'MESSAGE_NOT_FOUND'
        )
          throw error;
        changes.push({ id, message: null });
      }
    }
    return changes;
  }

  private contentHash(message: Message) {
    // Labels and historyId do not change content-derived AI results.
    return createHash('sha256')
      .update(
        JSON.stringify([
          message.subject,
          message.fromAddress,
          message.fromName,
          message.toAddresses,
          message.ccAddresses,
          message.bccAddresses,
          message.replyToAddress,
          message.bodyText,
          message.bodyHtml,
          message.snippet,
          message.hasAttachments,
          message.sentAt,
        ]),
      )
      .digest('hex');
  }

  private async persist(
    tx: Tx,
    lease: Lease,
    changes: Change[],
    generation: string | null,
  ) {
    const touched = new Set<string>();
    for (const { id, message } of changes) {
      const key = { gmailAccountId: lease.accountId, gmailMessageId: id };
      const previous = await tx.gmailMessage.findUnique({
        where: { gmailAccountId_gmailMessageId: key },
      });
      if (previous?.gmailThreadId) touched.add(previous.gmailThreadId);
      if (!message) {
        await tx.gmailMessage.deleteMany({ where: key });
        continue;
      }
      const thread = await tx.gmailThread.upsert({
        where: {
          gmailAccountId_gmailThreadId: {
            gmailAccountId: lease.accountId,
            gmailThreadId: message.gmailThreadId,
          },
        },
        create: {
          gmailAccountId: lease.accountId,
          gmailThreadId: message.gmailThreadId,
        },
        update: {},
      });
      const hash = this.contentHash(message);
      // Old rows without a hash are compared with their existing normalized content.
      const changed =
        previous &&
        (previous.contentHash ??
          this.contentHash({
            ...previous,
            gmailThreadId: message.gmailThreadId,
          })) !== hash;
      const update = {
        ...message,
        gmailThreadId: thread.id,
        contentHash: hash,
        ...(generation ? { syncGeneration: generation } : {}),
        ...(changed
          ? {
              category: 'UNCLASSIFIED' as const,
              priority: 'UNCLASSIFIED' as const,
              processingStatus: 'PENDING' as const,
              aiSummary: null,
              requiresAction: null,
              actionDescription: null,
              deadlineAt: null,
              processedAt: null,
              processingError: null,
              analysis: Prisma.DbNull,
              analysisVersion: null,
              analyzedHash: null,
              requiresReply: null,
              actionResolvedAt: null,
            }
          : {}),
      };
      const savedMessage = await tx.gmailMessage.upsert({
        where: { gmailAccountId_gmailMessageId: key },
        create: { ...key, ...update },
        update,
      });
      if (!previous || changed)
        await enqueueGmailJob(tx, savedMessage.id, hash);
      if (!previous || changed) {
        await tx.gmailEmbeddingChunk.deleteMany({
          where: { messageId: savedMessage.id },
        });
        await enqueueGmailJob(
          tx,
          savedMessage.id,
          hash,
          'INDEX',
          'gmail-embedding-v1',
        );
      }
      touched.add(thread.id);
    }
    for (const id of touched) {
      const where = { gmailAccountId: lease.accountId, gmailThreadId: id };
      const count = await tx.gmailMessage.count({ where });
      if (count === 0) {
        await tx.gmailThread.deleteMany({
          where: { id, gmailAccountId: lease.accountId },
        });
        continue;
      }
      const unread = await tx.gmailMessage.count({
        where: { ...where, isUnread: true },
      });
      const latest = await tx.gmailMessage.findFirst({
        where,
        orderBy: [{ receivedAt: 'desc' }, { id: 'desc' }],
      });
      await tx.gmailThread.update({
        where: { id },
        data: {
          messageCount: count,
          isUnread: unread > 0,
          subject: latest?.subject ?? null,
          snippet: latest?.snippet ?? null,
          lastMessageAt: latest?.receivedAt ?? null,
        },
      });
    }
    return touched.size;
  }

  private async drainPage(lease: Lease, state: GmailSyncState, size: number) {
    const changes = await this.readChanges(
      lease,
      state.pendingMessageIds.slice(0, size),
    );
    const remaining = state.pendingMessageIds.slice(changes.length);
    const threadsUpdated = await this.fenced(lease, async (tx) => {
      const threads = await this.persist(
        tx,
        lease,
        changes,
        state.bootstrapStatus === 'COMPLETED'
          ? null
          : state.bootstrapGeneration,
      );
      const data: Prisma.GmailSyncStateUpdateInput = {
        pendingMessageIds: remaining,
      };
      if (remaining.length === 0) {
        Object.assign(data, emptyPage);
        if (state.bootstrapStatus === 'IN_PROGRESS') {
          data.bootstrapPageToken = state.pendingNextPageToken;
          if (!state.pendingNextPageToken)
            data.bootstrapStatus = 'AWAITING_RECONCILIATION';
        } else if (state.pendingNextPageToken) {
          data.historyPageToken = state.pendingNextPageToken;
        } else {
          if (!state.pendingHistoryId) throw new GmailApiError('INTERNAL');
          data.historyPageToken = null;
          data.historyStartId = null;
          if (state.bootstrapStatus === 'AWAITING_RECONCILIATION') {
            data.cleanupPending = true;
            data.pendingHistoryId = state.pendingHistoryId;
          } else {
            data.lastHistoryId = state.pendingHistoryId;
          }
        }
      }
      await tx.gmailSyncState.update({
        where: { gmailAccountId: lease.accountId },
        data,
      });
      return threads;
    });
    const done =
      state.bootstrapStatus === 'COMPLETED' &&
      remaining.length === 0 &&
      !state.pendingNextPageToken;
    return { processed: changes.length, threadsUpdated, done };
  }

  private async cleanup(lease: Lease, state: GmailSyncState, size: number) {
    if (!state.bootstrapGeneration || !state.pendingHistoryId)
      throw new GmailApiError('INTERNAL');
    const stale = await this.prisma.gmailMessage.findMany({
      where: {
        gmailAccountId: lease.accountId,
        OR: [
          { syncGeneration: null },
          { syncGeneration: { not: state.bootstrapGeneration } },
        ],
      },
      select: { gmailMessageId: true },
      orderBy: { id: 'asc' },
      take: size,
    });
    // Listing is not a snapshot. Confirm each unseen row against Gmail before
    // removing it; a message skipped by shifting pages must never be deleted.
    const changes = await this.readChanges(
      lease,
      stale.map((item) => item.gmailMessageId),
    );
    const threadsUpdated = await this.fenced(lease, async (tx) => {
      const threads = await this.persist(
        tx,
        lease,
        changes,
        state.bootstrapGeneration,
      );
      if (stale.length === 0) {
        await tx.gmailSyncState.update({
          where: { gmailAccountId: lease.accountId },
          data: {
            bootstrapStatus: 'COMPLETED',
            bootstrapCompletedAt: new Date(),
            cleanupPending: false,
            lastHistoryId: state.pendingHistoryId,
            pendingHistoryId: null,
          },
        });
      }
      return threads;
    });
    return {
      processed: changes.length,
      threadsUpdated,
      done: stale.length === 0,
    };
  }

  private async recover(lease: Lease, error: GmailApiError) {
    return this.fenced(lease, async (tx) => {
      const state = await tx.gmailSyncState.findUniqueOrThrow({
        where: { gmailAccountId: lease.accountId },
      });
      if (state.recoveryCount >= MAX_RECOVERIES) throw error;
      const restartImport =
        error.kind === 'CURSOR_EXPIRED' ||
        state.bootstrapStatus === 'IN_PROGRESS';
      await tx.gmailSyncState.update({
        where: { gmailAccountId: lease.accountId },
        data: {
          ...emptyPage,
          historyStartId: null,
          historyPageToken: null,
          recoveryCount: { increment: 1 },
          ...(restartImport
            ? {
                bootstrapStatus: 'NOT_STARTED',
                bootstrapPageToken: null,
                bootstrapHistoryId: null,
                bootstrapGeneration: null,
                bootstrapCompletedAt: null,
                cleanupPending: false,
              }
            : {}),
        },
      });
    });
  }

  async refreshRecent(userId: string, accountId: string) {
    await this.assertAccount(userId, accountId);
    const page = await this.reader.listMessages(
      userId,
      accountId,
      20,
      undefined,
      'in:inbox',
    );
    const ids = page.messages.flatMap(({ id }) => (id ? [id] : []));
    if (!ids.length) return { processed: 0, partial: false };
    const result = await this.runSelected(userId, accountId, ids);
    return { processed: result.processed, partial: result.remaining.length > 0 };
  }

  async runSelected(userId: string, accountId: string, messageIds: string[]) {
    this.validateSize(messageIds.length);
    if (
      messageIds.some(
        (id) => typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id),
      )
    )
      throw new ConflictException('Invalid Gmail message ids');
    await this.assertAccount(userId, accountId);
    const lease = { userId, accountId, ownerId: randomUUID() };
    await this.acquire(lease);
    try {
      const state = await this.state(accountId);
      const ids = [...new Set(messageIds)];
      const changes = await this.readChanges(lease, ids);
      await this.fenced(lease, async (tx) => {
        await this.persist(tx, lease, changes, state.bootstrapGeneration);
        const total = await tx.gmailMessage.count({
          where: { gmailAccountId: accountId },
        });
        await tx.gmailSyncState.update({
          where: { gmailAccountId: accountId },
          data: {
            status: 'COMPLETED',
            lockOwnerId: null,
            lockExpiresAt: null,
            lastSyncCompletedAt: new Date(),
            lastSyncMessageCount: changes.length,
            totalMessagesSynced: total,
          },
        });
      });
      return {
        processed: changes.length,
        remaining: ids.slice(changes.length),
        bootstrapStatus: state.bootstrapStatus,
      };
    } catch (error) {
      await this.fail(lease, error);
      throw error;
    }
  }

  async runBatch(
    userId: string,
    accountId: string,
    size = 50,
  ): Promise<BatchResult> {
    this.validateSize(size);
    await this.assertAccount(userId, accountId);
    const lease = { userId, accountId, ownerId: randomUUID() };
    await this.acquire(lease);
    try {
      let state = await this.state(accountId);
      if (state.bootstrapStatus === 'NOT_STARTED') {
        await this.initialize(lease);
        state = await this.state(accountId);
      }
      let result: { processed: number; threadsUpdated: number; done: boolean };
      try {
        if (state.cleanupPending) {
          result = await this.cleanup(lease, state, size);
        } else {
          if (!state.pendingPageReady) {
            await this.stagePage(lease, state, size);
            state = await this.state(accountId);
          }
          result = await this.drainPage(lease, state, size);
        }
      } catch (error) {
        if (
          !(error instanceof GmailApiError) ||
          !['CURSOR_EXPIRED', 'PAGE_TOKEN_INVALID'].includes(error.kind)
        )
          throw error;
        await this.recover(lease, error);
        result = { processed: 0, threadsUpdated: 0, done: false };
      }
      await this.fenced(lease, async (tx) => {
        const total = await tx.gmailMessage.count({
          where: { gmailAccountId: accountId },
        });
        await tx.gmailSyncState.update({
          where: { gmailAccountId: accountId },
          data: {
            status: 'COMPLETED',
            lockOwnerId: null,
            lockExpiresAt: null,
            lastSyncCompletedAt: new Date(),
            lastSyncMessageCount: result.processed,
            totalMessagesSynced: total,
            syncRequested: !result.done,
            nextRunAt: result.done ? null : new Date(),
            retryCount: 0,
            ...(result.done
              ? { lastSuccessfulSyncAt: new Date(), recoveryCount: 0 }
              : {}),
          },
        });
      });
      const latest = await this.state(accountId);
      return {
        success: true,
        accountId,
        phase: latest.cleanupPending ? 'CLEANUP' : latest.bootstrapStatus,
        processed: result.processed,
        threadsUpdated: result.threadsUpdated,
        hasMore: !result.done,
        bootstrapStatus: latest.bootstrapStatus,
      };
    } catch (error) {
      // An old worker cannot release or overwrite the successor's state.
      await this.fail(lease, error);
      if (error instanceof ConflictException || error instanceof GmailApiError)
        throw error;
      throw new BadGatewayException('Unable to synchronize Gmail messages');
    }
  }

  private async fail(lease: Lease, error: unknown) {
    const retryable = !(error instanceof GmailApiError) || error.retryable;
    const code =
      error instanceof GmailApiError
        ? error.kind
        : error instanceof ConflictException
          ? 'LOCK_LOST'
          : 'INTERNAL';
    try {
      await this.fenced(lease, async (tx) => {
        const state = await tx.gmailSyncState.findUniqueOrThrow({
          where: { gmailAccountId: lease.accountId },
        });
        const retries = state.retryCount + 1;
        const retry = retryable && retries <= MAX_RETRIES;
        const wait = Math.max(
          error instanceof GmailApiError ? error.retryAfterMs : 0,
          Math.min(60_000, 1000 * 2 ** retries) +
            Math.floor(Math.random() * 1000),
        );
        await tx.gmailSyncState.update({
          where: { gmailAccountId: lease.accountId },
          data: {
            status: 'FAILED',
            lockOwnerId: null,
            lockExpiresAt: null,
            lastError: code,
            lastSyncCompletedAt: new Date(),
            retryCount: retries,
            syncRequested: retry,
            nextRunAt: retry ? new Date(Date.now() + wait) : null,
          },
        });
      });
    } catch {
      // Database outage: the durable request and expired lease allow recovery.
    }
  }
}
