import {
  Controller,
  Post,
  Headers,
  Body,
  UnauthorizedException,
  HttpCode,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { IsString, MinLength, MaxLength, IsUUID } from 'class-validator';
import { assertCapabilitySession } from '../security/capability-session';
import { SkipThrottle } from '@nestjs/throttler';
import { secureEqual } from '../gmail/gmail-tool.controller';
import { modelSafeValue } from '../gmail/gmail-model-safety';
import { MemoryService } from '../memory/memory.service';
import { CentralPlanner } from './central-planner.service';
import { CentralPlanDto } from './assistant.controller';
class MemoryRecallDto {
  @IsString() @MinLength(1) @MaxLength(1000) query!: string;
}
class ContextDto {
  @IsUUID() conversationId!: string;
}
@Controller('internal/assistant')
@SkipThrottle({ auth: true })
export class AssistantToolsController {
  constructor(
    readonly planner: CentralPlanner,
    readonly memories: MemoryService,
    readonly config: ConfigService,
    readonly jwt: JwtService,
  ) {}
  private async owner(key: string | undefined, token: string | undefined) {
    const expected = this.config.getOrThrow<string>(
      'AI_SERVICE_INTERNAL_API_KEY',
    );
    if (!key || !expected || !secureEqual(key, expected) || !token)
      throw new UnauthorizedException();
    let context: { type: string; userId: string; conversationId: string };
    try {
      context = await this.jwt.verifyAsync(token, { algorithms: ['HS256'] });
    } catch {
      throw new UnauthorizedException();
    }
    if (
      context.type !== 'gmail-tool-context' ||
      typeof context.userId !== 'string' ||
      typeof context.conversationId !== 'string' ||
      !(await this.planner.prisma.conversation.findFirst({
        where: {
          id: context.conversationId,
          userId: context.userId,
          user: { isActive: true },
        },
        select: { id: true },
      }))
    )
      throw new UnauthorizedException();
    await assertCapabilitySession(this.planner.prisma, context);
    return context;
  }
  @Post('context') @HttpCode(200) async context(
    @Headers('x-internal-api-key') key: string | undefined,
    @Headers('x-gmail-capability') token: string | undefined,
    @Body() dto: ContextDto,
  ) {
    const authorized = await this.owner(key, token);
    if (authorized.conversationId !== dto.conversationId)
      throw new UnauthorizedException();
    return { conversationId: authorized.conversationId };
  }
  @Post('plan') @HttpCode(200) async plan(
    @Headers('x-internal-api-key') key: string | undefined,
    @Headers('x-gmail-capability') token: string | undefined,
    @Body() dto: CentralPlanDto,
  ) {
    return modelSafeValue(
      await this.planner.prepare(
        (await this.owner(key, token)).userId,
        dto.day,
      ),
    );
  }
  @Post('memory') @HttpCode(200) async memory(
    @Headers('x-internal-api-key') key: string | undefined,
    @Headers('x-gmail-capability') token: string | undefined,
    @Body() dto: MemoryRecallDto,
  ) {
    return modelSafeValue({
      kind: 'MEMORY_RECALL',
      scope: 'local-non-private',
      memories: await this.memories.context(
        (await this.owner(key, token)).userId,
        dto.query,
      ),
    });
  }
}
