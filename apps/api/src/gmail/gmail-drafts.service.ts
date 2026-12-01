import {
  Injectable,
  ConflictException,
  NotFoundException,
  BadRequestException,
} from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
import { GmailMailboxService } from './gmail-mailbox.service';
import { GmailIntelligenceClient } from './gmail-intelligence-client.service';
import { GmailSenderService, buildReplyMime } from './gmail-sender.service';
import { modelSafeText } from './gmail-model-safety';
export interface DraftInput {
  toAddress: string;
  subject: string;
  body: string;
  replyToMessageId?: string;
}
export function draftHash(input: DraftInput) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        input.toAddress,
        input.subject,
        input.body,
        input.replyToMessageId ?? null,
      ]),
    )
    .digest('hex');
}

@Injectable()
export class GmailDraftsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly mailbox: GmailMailboxService,
    private readonly ai: GmailIntelligenceClient,
    private readonly sender: GmailSenderService,
  ) {}
  async create(userId: string, accountId: string, input: DraftInput) {
    if (
      !(await this.prisma.gmailAccount.findFirst({
        where: { id: accountId, userId, isActive: true },
      }))
    )
      throw new NotFoundException('Gmail account not found');
    if (
      !/^[^<>\s@]+@[^<>\s@]+\.[^<>\s@]+$/.test(input.toAddress) ||
      /[\r\n]/.test(input.subject) ||
      !input.subject ||
      input.subject.length > 300 ||
      !input.body ||
      input.body.length > 20000
    )
      throw new BadRequestException('Invalid draft');
    if (input.replyToMessageId)
      await this.mailbox.message(userId, accountId, input.replyToMessageId);
    return this.prisma.gmailReplyDraft.create({
      data: {
        gmailAccountId: accountId,
        ...input,
        contentHash: draftHash(input),
      },
    });
  }
  async generate(
    userId: string,
    accountId: string,
    messageId: string,
    instructions: string,
  ) {
    if (instructions.length > 2000)
      throw new BadRequestException('Instructions too long');
    const m = await this.mailbox.message(userId, accountId, messageId);
    await this.mailbox.reserve(accountId);
    const generated = await this.ai.call<{ body: string }>('draft', {
      subject: modelSafeText(m.subject ?? '').slice(0, 1000),
      text: modelSafeText(m.bodyText ?? m.snippet ?? '').slice(0, 15000),
      instructions,
    });
    if (!generated || typeof generated.body !== 'string')
      throw new BadRequestException('Invalid generated draft');
    return this.create(userId, accountId, {
      toAddress: m.fromAddress ?? '',
      subject: ('Re: ' + (m.subject ?? '')).slice(0, 300),
      body: generated.body,
      replyToMessageId: messageId,
    });
  }
  async get(userId: string, draftId: string) {
    const draft = await this.prisma.gmailReplyDraft.findFirst({
      where: { id: draftId, gmailAccount: { userId, isActive: true } },
    });
    if (!draft) throw new NotFoundException('Gmail draft not found');
    return draft;
  }
  async list(userId: string, accountId: string, offset = 0) {
    if (!Number.isInteger(offset) || offset < 0 || offset > 10000)
      throw new BadRequestException('Invalid draft offset');
    const account = await this.prisma.gmailAccount.findFirst({
      where: { id: accountId, userId, isActive: true },
      select: { id: true },
    });
    if (!account) throw new NotFoundException('Gmail account not found');
    return this.prisma.gmailReplyDraft.findMany({
      where: { gmailAccountId: accountId },
      orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }],
      skip: offset,
      take: 50,
      select: {
        id: true,
        gmailAccountId: true,
        toAddress: true,
        subject: true,
        body: true,
        status: true,
        replyToMessageId: true,
      },
    });
  }
  async edit(userId: string, draftId: string, input: DraftInput) {
    const draft = await this.get(userId, draftId);
    if (draft.status !== 'DRAFT')
      throw new ConflictException('Only an unsent draft can be edited');
    if (
      !/^[^<>\s@]+@[^<>\s@]+\.[^<>\s@]+$/.test(input.toAddress) ||
      /[\r\n]/.test(input.subject) ||
      !input.subject ||
      input.subject.length > 300 ||
      !input.body ||
      input.body.length > 20000
    )
      throw new BadRequestException('Invalid draft');
    if (input.replyToMessageId)
      await this.mailbox.message(
        userId,
        draft.gmailAccountId,
        input.replyToMessageId,
      );
    const changed = await this.prisma.gmailReplyDraft.updateMany({
      where: { id: draft.id, status: 'DRAFT', contentHash: draft.contentHash },
      data: {
        ...input,
        replyToMessageId: input.replyToMessageId ?? null,
        contentHash: draftHash(input),
      },
    });
    if (!changed.count)
      throw new ConflictException('Draft changed concurrently');
    return this.get(userId, draftId);
  }
  async reconcile(userId: string, draftId: string) {
    const draft = await this.get(userId, draftId);
    if (!['UNKNOWN', 'SENDING'].includes(draft.status)) return draft;
    const account = await this.prisma.gmailAccount.findFirstOrThrow({
      where: { id: draft.gmailAccountId, userId, isActive: true },
    });
    const id = await this.sender.findSent(
      userId,
      account.id,
      'lifeflow.' + draft.id + '@' + account.email.split('@')[1],
    );
    if (!id) return { ...draft, reconciled: false };
    return this.prisma.gmailReplyDraft.update({
      where: { id: draft.id },
      data: { status: 'SENT', providerMessageId: id, lastError: null },
    });
  }
  async requestApproval(userId: string, draftId: string) {
    const draft = await this.get(userId, draftId);
    if (draft.status !== 'DRAFT')
      throw new ConflictException('Draft cannot be sent');
    return this.prisma.$transaction(async (tx) => {
      const conversation = await tx.conversation.create({
        data: { userId, title: 'Aprovar envio: ' + draft.subject.slice(0, 70) },
      });
      const approval = await tx.toolApproval.create({
        data: {
          conversationId: conversation.id,
          interruptId: 'gmail-local:' + randomUUID(),
          toolName: 'send_gmail_reply',
          toolIndex: 0,
          arguments: { draft_id: draft.id, draft_hash: draft.contentHash },
        },
      });
      return {
        conversationId: conversation.id,
        pendingApproval: approval,
        draft,
      };
    });
  }
  async sendApproved(
    userId: string,
    draftId: string,
    hash: string,
    approvalId: string,
    conversationId: string,
  ) {
    const approval = await this.prisma.toolApproval.findFirst({
      where: {
        id: approvalId,
        conversationId,
        conversation: { userId },
        status: 'PROCESSING',
        decisionApproved: true,
        toolName: 'send_gmail_reply',
      },
    });
    const args = approval?.arguments as
      { draft_id?: string; draft_hash?: string } | undefined;
    if (!approval || args?.draft_id !== draftId || args.draft_hash !== hash)
      throw new ConflictException('Exact draft approval required');
    const draft = await this.get(userId, draftId);
    if (draft.contentHash !== hash)
      throw new ConflictException('Draft changed after approval');
    if (draft.status === 'SENT')
      return {
        sent: true,
        draftId,
        providerMessageId: draft.providerMessageId,
        reused: true,
      };
    const claimed = await this.prisma.gmailReplyDraft.updateMany({
      where: { id: draftId, status: 'DRAFT', contentHash: hash },
      data: { status: 'SENDING', lastError: null },
    });
    if (!claimed.count)
      throw new ConflictException(
        'Send in progress or outcome requires reconciliation',
      );
    try {
      const account = await this.prisma.gmailAccount.findFirstOrThrow({
        where: { id: draft.gmailAccountId, userId, isActive: true },
      });
      if (
        !account.scopes.includes('https://www.googleapis.com/auth/gmail.send')
      )
        throw new Error('Missing send scope');
      const original = draft.replyToMessageId
        ? await this.prisma.gmailMessage.findFirst({
            where: { id: draft.replyToMessageId, gmailAccountId: account.id },
            include: { thread: true },
          })
        : null;
      const raw = buildReplyMime({
        from: account.email,
        to: draft.toAddress,
        subject: draft.subject,
        body: draft.body,
        messageId:
          '<lifeflow.' + draft.id + '@' + account.email.split('@')[1] + '>',
        inReplyTo: original?.internetMessageId ?? undefined,
      });
      const providerMessageId = await this.sender.send(
        userId,
        account.id,
        raw,
        original?.thread?.gmailThreadId,
      );
      await this.prisma.gmailReplyDraft.update({
        where: { id: draft.id },
        data: { status: 'SENT', providerMessageId },
      });
      return { sent: true, draftId, providerMessageId, reused: false };
    } catch {
      await this.prisma.gmailReplyDraft.updateMany({
        where: { id: draft.id, status: 'SENDING' },
        data: {
          status: 'UNKNOWN',
          lastError: 'SEND_OUTCOME_REQUIRES_RECONCILIATION',
        },
      });
      throw new ConflictException(
        'Send outcome requires reconciliation; automatic resend is disabled',
      );
    }
  }
  async decideLocal(userId: string, approvalId: string, approved: boolean) {
    const approval = await this.prisma.toolApproval.findFirstOrThrow({
      where: { id: approvalId, conversation: { userId }, status: 'PROCESSING' },
    });
    const args = approval.arguments as { draft_id: string; draft_hash: string };
    if (!approved) {
      await this.prisma.toolApproval.update({
        where: { id: approval.id },
        data: { status: 'REJECTED', decidedAt: new Date() },
      });
      return {
        status: 'completed',
        approval: { id: approval.id, status: 'REJECTED' },
        conversationId: approval.conversationId,
      };
    }
    try {
      const sent = await this.sendApproved(
        userId,
        args.draft_id,
        args.draft_hash,
        approval.id,
        approval.conversationId,
      );
      await this.prisma.toolApproval.update({
        where: { id: approval.id },
        data: { status: 'APPROVED', decidedAt: new Date() },
      });
      return {
        status: 'completed',
        approval: { id: approval.id, status: 'APPROVED' },
        conversationId: approval.conversationId,
        ...sent,
      };
    } catch (error) {
      await this.prisma.toolApproval.update({
        where: { id: approval.id },
        data: { status: 'FAILED', decidedAt: new Date() },
      });
      throw error;
    }
  }
}
