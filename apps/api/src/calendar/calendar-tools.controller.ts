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
import { CalendarQuery } from './calendar-query.service';
import { CalendarCommands } from './calendar-commands.service';
class CalendarToolDto {
  @IsObject() args!: Record<string, unknown>;
}
@Controller('internal/calendar/tools')
@SkipThrottle({ auth: true })
export class CalendarToolsController {
  constructor(
    private readonly calendars: CalendarQuery,
    private readonly commands: CalendarCommands,
    private readonly config: ConfigService,
    private readonly jwt: JwtService,
  ) {}
  @Post(':tool')
  async run(
    @Param('tool') tool: string,
    @Headers('x-internal-api-key') key: string | undefined,
    @Headers('x-gmail-capability') token: string | undefined,
    @Body() dto: CalendarToolDto,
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
    if (
      context.type !== 'gmail-tool-context' ||
      typeof context.userId !== 'string' ||
      typeof context.conversationId !== 'string' ||
      !(await this.calendars.prisma.conversation.findFirst({
        where: {
          id: context.conversationId,
          userId: context.userId,
          user: { isActive: true },
        },
        select: { id: true },
      }))
    )
      throw new UnauthorizedException();
    await assertCapabilitySession(this.calendars.prisma, context);
    let result: unknown;
    const args = dto.args;
    const string = (name: string, max = 1024) => {
      const value = args[name];
      if (typeof value !== 'string' || !value || value.length > max)
        throw new BadRequestException('Invalid ' + name);
      return value;
    };
    if (this.commands.isWrite(tool)) {
      if (typeof context.approvalId !== 'string')
        throw new ConflictException('Persisted Calendar approval required');
      result = await this.commands.execute(
        context.userId,
        context.conversationId,
        context.approvalId,
        tool,
        args,
      );
    } else if (tool === 'calendar_list') {
      if (Object.keys(args).length)
        throw new BadRequestException('No arguments expected');
      result = await this.calendars.collections(context.userId);
    } else if (tool === 'calendar_events')
      result = await this.calendars.list(
        context.userId,
        string('calendar_id'),
        string('start', 40),
        string('end', 40),
        true,
      );
    else if (tool === 'calendar_read')
      result = await this.calendars.read(
        context.userId,
        string('calendar_id'),
        string('event_id'),
        true,
      );
    else if (tool === 'calendar_conflicts')
      result = await this.calendars.availability(
        context.userId,
        string('start', 40),
        string('end', 40),
      );
    else if (tool === 'calendar_suggestions') {
      const minutes = args.minutes ?? 30;
      if (typeof minutes !== 'number')
        throw new BadRequestException('Invalid minutes');
      result = await this.calendars.suggestions(
        context.userId,
        string('start', 40),
        string('end', 40),
        minutes,
      );
    } else if (tool === 'calendar_mutation_status')
      result = await this.commands.receipt(
        context.userId,
        string('mutation_id'),
      );
    else throw new BadRequestException('Unknown Calendar tool');
    return modelSafeValue(result);
  }
}
