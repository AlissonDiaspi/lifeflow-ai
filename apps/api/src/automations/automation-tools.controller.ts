import { assertCapabilitySession } from '../security/capability-session';
import {
  Controller,
  Post,
  Param,
  Headers,
  Body,
  UnauthorizedException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { IsObject } from 'class-validator';
import { SkipThrottle } from '@nestjs/throttler';
import { secureEqual } from '../gmail/gmail-tool.controller';
import { modelSafeValue } from '../gmail/gmail-model-safety';
import { AutomationCommands } from './automation-commands.service';
class AutomationToolDto {
  @IsObject() args!: Record<string, unknown>;
}
@Controller('internal/automations/tools')
@SkipThrottle({ auth: true })
export class AutomationToolsController {
  constructor(
    readonly commands: AutomationCommands,
    readonly config: ConfigService,
    readonly jwt: JwtService,
  ) {}
  @Post(':tool') async run(
    @Param('tool') tool: string,
    @Headers('x-internal-api-key') key: string | undefined,
    @Headers('x-gmail-capability') token: string | undefined,
    @Body() dto: AutomationToolDto,
  ) {
    const expected = this.config.getOrThrow<string>(
      'AI_SERVICE_INTERNAL_API_KEY',
    );
    if (!key || !expected || !secureEqual(key, expected) || !token)
      throw new UnauthorizedException();
    let context: {
      type: string;
      userId: string;
      conversationId: string;
      approvalId?: string;
    };
    try {
      context = await this.jwt.verifyAsync(token, { algorithms: ['HS256'] });
    } catch {
      throw new UnauthorizedException();
    }
    const service = this.commands.service;
    if (
      context.type !== 'gmail-tool-context' ||
      typeof context.userId !== 'string' ||
      typeof context.conversationId !== 'string' ||
      !(await service.prisma.conversation.findFirst({
        where: {
          id: context.conversationId,
          userId: context.userId,
          user: { isActive: true },
        },
        select: { id: true },
      }))
    )
      throw new UnauthorizedException();
    await assertCapabilitySession(service.prisma, context);
    if (this.commands.isWrite(tool)) {
      if (typeof context.approvalId !== 'string')
        throw new ConflictException('Persisted approval required');
      return modelSafeValue(
        await this.commands.execute(
          context.userId,
          context.conversationId,
          context.approvalId,
          tool,
          dto.args,
        ),
      );
    }
    if (Object.keys(dto.args).length)
      throw new BadRequestException('No arguments expected');
    if (tool === 'automation_list')
      return modelSafeValue(await service.list(context.userId));
    if (tool === 'automation_history')
      return modelSafeValue(
        (await service.history(context.userId)).map((row) => ({
          id: row.id,
          ruleId: row.ruleId,
          status: row.status,
          attempts: row.attempts,
          lastError: row.lastError,
          createdAt: row.createdAt.toISOString(),
          finishedAt: row.finishedAt?.toISOString() ?? null,
          expiresAt: row.expiresAt?.toISOString() ?? null,
          approved: row.approved,
        })),
      );
    throw new BadRequestException('Unknown automation tool');
  }
}
