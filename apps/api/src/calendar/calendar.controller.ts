import {
  Controller,
  UseGuards,
  Get,
  Post,
  Patch,
  Param,
  Query,
  Body,
  BadRequestException,
  HttpCode,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { IsString, MaxLength, IsInt, Min, Max } from 'class-validator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/types/jwt-payload';
import { DecideApprovalDto } from '../chat/dto/decide-approval.dto';
import { Optional } from '../tasks/tasks.dto';
import { CalendarQuery } from './calendar-query.service';
import { CalendarCommands } from './calendar-commands.service';
import { CalendarSyncWorker } from './calendar-sync.worker';
import { CalendarProposalDto, CalendarSelectionDto } from './calendar.dto';
export class CalendarWindowDto {
  @IsString() @MaxLength(40) start!: string;
  @IsString() @MaxLength(40) end!: string;
  @Optional() @IsInt() @Min(5) @Max(480) minutes?: number;
}
@Controller('calendar')
@UseGuards(JwtAuthGuard)
@SkipThrottle({ auth: true })
export class CalendarController {
  constructor(
    private readonly calendars: CalendarQuery,
    private readonly commands: CalendarCommands,
    private readonly sync: CalendarSyncWorker,
  ) {}
  @Get('calendars') list(@CurrentUser() u: AuthenticatedUser) {
    return this.calendars.collections(u.id);
  }
  @Post('accounts/:id/calendars/refresh') refresh(
    @CurrentUser() u: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.calendars.refresh(u.id, id);
  }
  @Patch('calendars/:id') select(
    @CurrentUser() u: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: CalendarSelectionDto,
  ) {
    return this.calendars.select(u.id, id, dto.enabled);
  }
  @Get('calendars/:id/events') events(
    @CurrentUser() u: AuthenticatedUser,
    @Param('id') id: string,
    @Query('start') start: string,
    @Query('end') end: string,
  ) {
    if (typeof start !== 'string' || typeof end !== 'string')
      throw new BadRequestException('Provide an offset-aware start/end window');
    return this.calendars.list(u.id, id, start, end);
  }
  @Get('calendars/:id/events/:eventId') event(
    @CurrentUser() u: AuthenticatedUser,
    @Param('id') id: string,
    @Param('eventId') eventId: string,
  ) {
    return this.calendars.read(u.id, id, eventId);
  }
  @Get('calendars/:id/cache') cache(
    @CurrentUser() u: AuthenticatedUser,
    @Param('id') id: string,
    @Query('offset') offset?: string,
  ) {
    return this.calendars.cache(
      u.id,
      id,
      offset === undefined ? 0 : Number(offset),
    );
  }
  @Post('calendars/:id/sync') @HttpCode(202) requestSync(
    @CurrentUser() u: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.sync.request(u.id, id);
  }
  @Post('availability') availability(
    @CurrentUser() u: AuthenticatedUser,
    @Body() dto: CalendarWindowDto,
  ) {
    return this.calendars.availability(u.id, dto.start, dto.end);
  }
  @Post('suggestions') suggestions(
    @CurrentUser() u: AuthenticatedUser,
    @Body() dto: CalendarWindowDto,
  ) {
    return this.calendars.suggestions(u.id, dto.start, dto.end, dto.minutes);
  }
  @Post('proposals') proposal(
    @CurrentUser() u: AuthenticatedUser,
    @Body() dto: CalendarProposalDto,
  ) {
    return this.commands.propose(u.id, dto.tool, dto.args, dto.conversationId);
  }
  @Post('approvals/:id/decision') decide(
    @CurrentUser() u: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: DecideApprovalDto,
  ) {
    return this.commands.decideLocal(u.id, id, dto.approved);
  }
  @Get('mutations/:id') receipt(
    @CurrentUser() u: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.commands.receipt(u.id, id);
  }
  @Post('mutations/:id/reconcile') reconcile(
    @CurrentUser() u: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.commands.reconcile(u.id, id);
  }
}
