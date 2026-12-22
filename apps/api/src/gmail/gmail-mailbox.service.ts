import {
  Injectable,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import type { Prisma } from '../../generated/prisma/client';
import { GmailSearchService } from './gmail-search.service';

@Injectable()
export class GmailMailboxService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: GmailSearchService,
  ) {}
  reserve(accountId: string) {
    return this.access.reserve(accountId);
  }
  async message(userId: string, accountId: string, messageId: string) {
    await this.access.authorized(userId, accountId);
    const m = await this.prisma.gmailMessage.findFirst({
      where: { id: messageId, gmailAccountId: accountId },
      select: {
        id: true,
        gmailMessageId: true,
        gmailThreadId: true,
        subject: true,
        fromAddress: true,
        toAddresses: true,
        bodyText: true,
        snippet: true,
        receivedAt: true,
        labelIds: true,
        aiSummary: true,
        requiresAction: true,
        requiresReply: true,
        deadlineAt: true,
        analysis: true,
        category: true,
        priority: true,
      },
    });
    if (!m) throw new NotFoundException('Gmail message not found');
    return {
      ...m,
      bodyText: m.bodyText?.slice(0, 20000) ?? null,
      reference: 'gmail:' + m.id,
    };
  }
  async messages(
    userId: string,
    accountId: string,
    limit = 20,
    cursor?: string,
  ) {
    await this.access.authorized(userId, accountId);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw new BadRequestException('Invalid limit');
    let after: Prisma.GmailMessageWhereInput = {};
    if (cursor) {
      const anchor = await this.prisma.gmailMessage.findFirst({
        where: { id: cursor, gmailAccountId: accountId },
        select: { id: true, receivedAt: true },
      });
      if (!anchor) throw new BadRequestException('Invalid message cursor');
      // UUID is only a tie-breaker. Page through the same chronological order
      // even when newer messages arrive between requests; undated mail comes last.
      after = anchor.receivedAt
        ? {
            OR: [
              { receivedAt: { lt: anchor.receivedAt } },
              { receivedAt: anchor.receivedAt, id: { lt: anchor.id } },
              { receivedAt: null },
            ],
          }
        : { receivedAt: null, id: { lt: anchor.id } };
    }
    const rows = await this.prisma.gmailMessage.findMany({
      where: {
        gmailAccountId: accountId,
        ...after,
      },
      orderBy: [
        { receivedAt: { sort: 'desc', nulls: 'last' } },
        { id: 'desc' },
      ],
      take: limit + 1,
      select: {
        id: true,
        subject: true,
        fromAddress: true,
        receivedAt: true,
        isUnread: true,
        category: true,
        priority: true,
        aiSummary: true,
        requiresReply: true,
        deadlineAt: true,
        processingStatus: true,
      },
    });
    const hasMore = rows.length > limit,
      items = rows.slice(0, limit);
    return { items, nextCursor: hasMore ? items.at(-1)!.id : null };
  }
  async thread(userId: string, accountId: string, threadId: string) {
    await this.access.authorized(userId, accountId);
    const thread = await this.prisma.gmailThread.findFirst({
      where: { id: threadId, gmailAccountId: accountId },
    });
    if (!thread) throw new NotFoundException('Gmail thread not found');
    const messages = await this.prisma.gmailMessage.findMany({
      where: { gmailAccountId: accountId, gmailThreadId: threadId },
      orderBy: [{ receivedAt: 'asc' }, { id: 'asc' }],
      take: 101,
      select: {
        id: true,
        subject: true,
        fromAddress: true,
        aiSummary: true,
        snippet: true,
        receivedAt: true,
        requiresReply: true,
        analysis: true,
      },
    });
    return {
      ...thread,
      messages: messages.slice(0, 100),
      truncated: messages.length > 100,
      summary: messages.slice(0, 100).map((m) => ({
        reference: 'gmail:' + m.id,
        text: m.aiSummary ?? m.snippet ?? 'Sem resumo disponível',
      })),
      summaryType: 'extractive',
      analyzedMessages: messages.slice(0, 100).filter((m) => m.aiSummary)
        .length,
    };
  }
  async pending(userId: string, accountId: string, limit = 20) {
    await this.access.authorized(userId, accountId);
    if (!Number.isInteger(limit) || limit < 1 || limit > 100)
      throw new BadRequestException('Invalid limit');
    return this.prisma
      .$queryRaw`SELECT m.id,m.subject,m."fromAddress",m."receivedAt",m.priority,
      m."aiSummary",m."deadlineAt",m."actionDescription",m."requiresReply",m."requiresAction",m."isImportant",m."isUnread",m.analysis
      FROM "GmailMessage" m WHERE m."gmailAccountId"=${accountId}
      AND m."actionResolvedAt" IS NULL
      AND NOT ('SENT'=ANY(m."labelIds")) AND NOT ('TRASH'=ANY(m."labelIds")) AND NOT ('SPAM'=ANY(m."labelIds"))
      AND (m."requiresAction"=true OR (m."requiresReply"=true AND NOT EXISTS (SELECT 1 FROM "GmailMessage" s WHERE s."gmailAccountId"=m."gmailAccountId"
        AND s."gmailThreadId"=m."gmailThreadId" AND 'SENT'=ANY(s."labelIds")
        AND s."receivedAt">=m."receivedAt")))
      ORDER BY m."deadlineAt" ASC NULLS LAST,m."receivedAt" DESC,m.id LIMIT ${limit}`;
  }
  async resolve(
    userId: string,
    accountId: string,
    messageId: string,
    resolved: boolean,
  ) {
    await this.message(userId, accountId, messageId);
    await this.prisma.gmailMessage.updateMany({
      where: { id: messageId, gmailAccountId: accountId },
      data: { actionResolvedAt: resolved ? new Date() : null },
    });
    return { messageId, resolved };
  }
  async priorities(userId: string, accountId: string) {
    await this.access.authorized(userId, accountId);
    return this.prisma.gmailMessage.findMany({
      where: {
        gmailAccountId: accountId,
        priority: { in: ['HIGH', 'URGENT'] },
        NOT: { labelIds: { hasSome: ['SENT', 'SPAM', 'TRASH'] } },
      },
      orderBy: [{ deadlineAt: 'asc' }, { receivedAt: 'desc' }, { id: 'asc' }],
      take: 50,
      select: {
        id: true,
        subject: true,
        priority: true,
        aiSummary: true,
        deadlineAt: true,
        requiresReply: true,
        analysis: true,
      },
    });
  }
}
