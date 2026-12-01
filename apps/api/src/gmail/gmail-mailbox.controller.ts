import {
  Controller,
  Get,
  Patch,
  Param,
  Query,
  Body,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  IsBoolean,
  IsInt,
  IsIn,
  IsString,
  Min,
  Max,
  IsOptional,
  IsUUID,
} from 'class-validator';
import { Type } from 'class-transformer';
import {
  JwtAuthGuard,
  type AuthenticatedRequest,
} from '../auth/guards/jwt-auth.guard';
import { GmailMailboxService } from './gmail-mailbox.service';
import { GmailDashboardService } from './gmail-dashboard.service';
import { SkipThrottle } from '@nestjs/throttler';
export class PageDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(100) limit = 20;
  @IsOptional() @IsUUID() cursor?: string;
}
export class DigestDto {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(7) days = 1;
}
export class DigestSettingsDto {
  @IsBoolean() enabled!: boolean;
  @IsInt() @Min(0) @Max(23) hour = 8;
  @IsString() timezone = 'America/Bahia';
  @IsIn(['daily', 'weekly']) frequency: 'daily' | 'weekly' = 'daily';
  @IsInt() @Min(0) @Max(6) weekday = 0;
}
export class ResolveDto {
  @IsBoolean() resolved!: boolean;
}
@Controller('integrations/gmail/accounts/:accountId')
@SkipThrottle({ auth: true })
@UseGuards(JwtAuthGuard)
export class GmailMailboxController {
  constructor(
    private readonly mailbox: GmailMailboxService,
    private readonly dashboard: GmailDashboardService,
  ) {}
  @Get('local/messages')
  messages(
    @Req() r: AuthenticatedRequest,
    @Param('accountId') a: string,
    @Query() q: PageDto,
  ) {
    return this.mailbox.messages(r.user.id, a, q.limit, q.cursor);
  }
  @Get('local/messages/:messageId')
  message(
    @Req() r: AuthenticatedRequest,
    @Param('accountId') a: string,
    @Param('messageId') m: string,
  ) {
    return this.mailbox.message(r.user.id, a, m);
  }
  @Get('local/threads/:threadId')
  thread(
    @Req() r: AuthenticatedRequest,
    @Param('accountId') a: string,
    @Param('threadId') t: string,
  ) {
    return this.mailbox.thread(r.user.id, a, t);
  }
  @Get('pending')
  pending(
    @Req() r: AuthenticatedRequest,
    @Param('accountId') a: string,
    @Query() q: PageDto,
  ) {
    return this.mailbox.pending(r.user.id, a, q.limit);
  }
  @Get('priorities')
  priorities(@Req() r: AuthenticatedRequest, @Param('accountId') a: string) {
    return this.mailbox.priorities(r.user.id, a);
  }
  @Get('dashboard')
  dashboardStats(
    @Req() r: AuthenticatedRequest,
    @Param('accountId') a: string,
  ) {
    return this.dashboard.stats(r.user.id, a);
  }
  @Get('digest')
  digest(
    @Req() r: AuthenticatedRequest,
    @Param('accountId') a: string,
    @Query() q: DigestDto,
  ) {
    return this.dashboard.digest(r.user.id, a, q.days);
  }
  @Get('digests')
  digests(@Req() r: AuthenticatedRequest, @Param('accountId') a: string) {
    return this.dashboard.history(r.user.id, a);
  }
  @Get('digests/settings')
  settings(@Req() r: AuthenticatedRequest, @Param('accountId') a: string) {
    return this.dashboard.settings(r.user.id, a);
  }
  @Patch('digests/settings')
  configure(
    @Req() r: AuthenticatedRequest,
    @Param('accountId') a: string,
    @Body() b: DigestSettingsDto,
  ) {
    return this.dashboard.configure(r.user.id, a, b);
  }
  @Patch('local/messages/:messageId/resolve')
  resolve(
    @Req() r: AuthenticatedRequest,
    @Param('accountId') a: string,
    @Param('messageId') m: string,
    @Body() b: ResolveDto,
  ) {
    return this.mailbox.resolve(r.user.id, a, m, b.resolved);
  }
}
