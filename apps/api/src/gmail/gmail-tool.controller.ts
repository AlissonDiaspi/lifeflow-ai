import {
  Body,
  Controller,
  Headers,
  Post,
  Param,
  UnauthorizedException,
  BadRequestException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { timingSafeEqual } from 'node:crypto';
import { IsObject } from 'class-validator';
import { PrismaService } from '../prisma/prisma.service';
import { GmailMailboxService } from './gmail-mailbox.service';
import { GmailSearchService } from './gmail-search.service';
import { GmailDraftsService } from './gmail-drafts.service';
import { modelSafeValue } from './gmail-model-safety';
import { assertCapabilitySession } from '../security/capability-session';
export class GmailToolDto {
  @IsObject() args!: Record<string, unknown>;
}
export function secureEqual(a: string, b: string) {
  const left = Buffer.from(a),
    right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
@Controller('internal/gmail/tools')
export class GmailToolController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly jwt: JwtService,
    private readonly config: ConfigService,
    private readonly mailbox: GmailMailboxService,
    private readonly search: GmailSearchService,
    private readonly drafts: GmailDraftsService,
  ) {}
  @Post(':tool')
  async run(
    @Param('tool') tool: string,
    @Headers('x-internal-api-key') key: string | undefined,
    @Headers('x-gmail-capability') capability: string | undefined,
    @Body() body: GmailToolDto,
  ) {
    const expected = this.config.getOrThrow<string>(
      'AI_SERVICE_INTERNAL_API_KEY',
    );
    if (!key || !expected || !secureEqual(key, expected) || !capability)
      throw new UnauthorizedException();
    let ctx: {
      type?: string;
      userId: string;
      conversationId: string;
      approvalId?: string;
    };
    try {
      ctx = await this.jwt.verifyAsync(capability, { algorithms: ['HS256'] });
    } catch {
      throw new UnauthorizedException();
    }
    if (
      ctx.type !== 'gmail-tool-context' ||
      typeof ctx.userId !== 'string' ||
      typeof ctx.conversationId !== 'string' ||
      !(await this.prisma.conversation.findFirst({
        where: {
          id: ctx.conversationId,
          userId: ctx.userId,
          user: { isActive: true },
        },
        select: { id: true },
      }))
    )
      throw new UnauthorizedException();
    await assertCapabilitySession(this.prisma, ctx);
    const args = body.args;
    if (!args || typeof args !== 'object' || Array.isArray(args))
      throw new BadRequestException('Invalid arguments');
    const str = (name: string, max = 1000) => {
      const value = args[name];
      if (typeof value !== 'string' || !value || value.length > max)
        throw new BadRequestException('Invalid ' + name);
      return value;
    };
    const result = await (async () => {
      if (tool === 'gmail_accounts')
        return this.prisma.gmailAccount.findMany({
          where: { userId: ctx.userId, isActive: true },
          select: { id: true, email: true },
        });
      if (tool === 'gmail_drafts')
        return this.prisma.gmailReplyDraft.findMany({
          where: {
            gmailAccount: { userId: ctx.userId, isActive: true },
            status: 'DRAFT',
          },
          select: {
            id: true,
            gmailAccountId: true,
            toAddress: true,
            subject: true,
            body: true,
            contentHash: true,
          },
          orderBy: { createdAt: 'desc' },
          take: 10,
        });
      if (tool === 'send_gmail_reply')
        return this.drafts.sendApproved(
          ctx.userId,
          str('draft_id', 100),
          str('draft_hash', 100),
          ctx.approvalId ?? '',
          ctx.conversationId,
        );
      const account = str('account_id', 100);
      if (tool === 'gmail_search')
        return this.search.search(ctx.userId, account, str('query'), {
          limit: 5,
        });
      if (tool === 'gmail_read')
        return this.mailbox.message(
          ctx.userId,
          account,
          str('message_id', 100),
        );
      if (tool === 'gmail_thread')
        return this.mailbox.thread(ctx.userId, account, str('thread_id', 100));
      if (tool === 'gmail_pending')
        return this.mailbox.pending(ctx.userId, account);
      if (tool === 'gmail_priorities')
        return this.mailbox.priorities(ctx.userId, account);
      if (tool === 'gmail_draft_reply')
        return this.drafts.generate(
          ctx.userId,
          account,
          str('message_id', 100),
          str('instructions', 2000),
        );
      if (tool === 'gmail_suggestions') {
        const m = await this.mailbox.message(
          ctx.userId,
          account,
          str('message_id', 100),
        );
        return {
          reference: m.reference,
          analysis: m.analysis,
          suggestionsOnly: true,
        };
      }
      throw new BadRequestException('Unknown Gmail tool');
    })();
    return modelSafeValue(result);
  }
}
