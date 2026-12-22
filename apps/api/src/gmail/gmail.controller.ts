import {
  BadRequestException,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Post,
  Query,
  Req,
  UseGuards,
  Optional,
} from '@nestjs/common';

import type { Request } from 'express';
import { google } from 'googleapis';
import { SkipThrottle } from '@nestjs/throttler';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedRequest } from '../auth/guards/jwt-auth.guard';

import { GmailService } from './gmail.service';
import { GmailReaderService } from './gmail-reader.service';
import { GmailSyncService } from './gmail-sync.service';
import { GmailBootstrapService } from './gmail-bootstrap.service';
import { CalendarOAuth } from '../calendar/calendar-oauth.service';

@Controller('integrations/gmail')
@SkipThrottle({ auth: true })
export class GmailController {
  constructor(
    private readonly gmail: GmailService,
    private readonly gmailReader: GmailReaderService,
    private readonly gmailSync: GmailSyncService,
    private readonly gmailBootstrap: GmailBootstrapService,
    @Optional() private readonly calendarOAuth?: CalendarOAuth,
  ) {}

  @Get('connect')
  @UseGuards(JwtAuthGuard)
  connect(@Req() req: Request) {
    const user = (req as AuthenticatedRequest).user;

    return this.gmail.connect(user.id);
  }

  @Get('callback')
  callback(
    @Query('state') state?: string,
    @Query('code') code?: string,
    @Query('error') error?: string,
  ) {
    if (state?.startsWith('calendar.') && this.calendarOAuth)
      return this.calendarOAuth.callback(state, code, error);
    return this.gmail.callback(state, code, error);
  }

  @Get('accounts')
  @UseGuards(JwtAuthGuard)
  accounts(@Req() req: Request) {
    const user = (req as AuthenticatedRequest).user;

    return this.gmail.listAccounts(user.id);
  }

  @Delete('accounts/:accountId')
  @UseGuards(JwtAuthGuard)
  disconnect(@Req() req: Request, @Param('accountId') accountId: string) {
    const user = (req as AuthenticatedRequest).user;

    return this.gmail.disconnect(user.id, accountId);
  }

  @Get('accounts/:accountId/check')
  @UseGuards(JwtAuthGuard)
  async checkConnection(
    @Req() req: Request,
    @Param('accountId') accountId: string,
  ) {
    const user = (req as AuthenticatedRequest).user;

    const oauth = await this.gmail.getAuthorizedClient(user.id, accountId);

    const gmail = google.gmail({
      version: 'v1',
      auth: oauth,
    });

    const response = await gmail.users.getProfile({
      userId: 'me',
    });

    return {
      connected: true,
      email: response.data.emailAddress,
    };
  }

  @Get('accounts/:accountId/messages')
  @UseGuards(JwtAuthGuard)
  async listMessages(
    @Req() req: Request,
    @Param('accountId') accountId: string,
    @Query('maxResults') maxResults?: string,
    @Query('pageToken') pageToken?: string,
  ) {
    const user = (req as AuthenticatedRequest).user;

    const parsedMaxResults = maxResults === undefined ? 10 : Number(maxResults);

    if (
      !Number.isInteger(parsedMaxResults) ||
      parsedMaxResults < 1 ||
      parsedMaxResults > 100
    ) {
      throw new BadRequestException(
        'maxResults must be an integer between 1 and 100',
      );
    }

    return this.gmailReader.listMessages(
      user.id,
      accountId,
      parsedMaxResults,
      pageToken,
    );
  }

  @Get('accounts/:accountId/messages/:messageId')
  @UseGuards(JwtAuthGuard)
  async getMessage(
    @Req() req: Request,
    @Param('accountId') accountId: string,
    @Param('messageId') messageId: string,
  ) {
    const user = (req as AuthenticatedRequest).user;

    return this.gmailReader.getMessage(user.id, accountId, messageId);
  }

  @Post('accounts/:accountId/recent')
  @HttpCode(200)
  @UseGuards(JwtAuthGuard)
  refreshRecent(@Req() req: Request, @Param('accountId') accountId: string) {
    const user = (req as AuthenticatedRequest).user;
    return this.gmailSync.refreshRecent(user.id, accountId);
  }

  @Post('accounts/:accountId/sync')
  @HttpCode(202)
  @UseGuards(JwtAuthGuard)
  async synchronize(
    @Req() req: Request,
    @Param('accountId') accountId: string,
    @Query('limit') limit?: string,
  ) {
    const user = (req as AuthenticatedRequest).user;

    const parsedLimit = limit === undefined ? 20 : Number(limit);

    if (
      !Number.isInteger(parsedLimit) ||
      parsedLimit < 1 ||
      parsedLimit > 100
    ) {
      throw new BadRequestException(
        'limit must be an integer between 1 and 100',
      );
    }

    return this.gmailSync.sync(user.id, accountId, parsedLimit);
  }

  @Get('accounts/:accountId/sync/status')
  @UseGuards(JwtAuthGuard)
  async syncStatus(@Req() req: Request, @Param('accountId') accountId: string) {
    const user = (req as AuthenticatedRequest).user;

    return this.gmailSync.getStatus(user.id, accountId);
  }

  @Get('accounts/:accountId/history/profile')
  @UseGuards(JwtAuthGuard)
  async historyProfile(
    @Req() req: Request,
    @Param('accountId') accountId: string,
  ) {
    const user = (req as AuthenticatedRequest).user;

    return this.gmailReader.getMailboxProfile(user.id, accountId);
  }

  @Get('accounts/:accountId/history')
  @UseGuards(JwtAuthGuard)
  async history(
    @Req() req: Request,
    @Param('accountId') accountId: string,
    @Query('startHistoryId') startHistoryId?: string,
    @Query('pageToken') pageToken?: string,
  ) {
    if (!startHistoryId || !/^\d+$/.test(startHistoryId)) {
      throw new BadRequestException('A valid startHistoryId is required');
    }

    return this.gmailReader.listHistory(
      (req as AuthenticatedRequest).user.id,
      accountId,
      startHistoryId,
      pageToken,
    );
  }
  @Post('accounts/:accountId/bootstrap')
  @HttpCode(202)
  @UseGuards(JwtAuthGuard)
  async bootstrap(
    @Req() req: Request,
    @Param('accountId') accountId: string,
    @Query('batchSize') batchSize?: string,
  ) {
    const size = batchSize === undefined ? 50 : Number(batchSize);

    if (!Number.isInteger(size) || size < 1 || size > 100) {
      throw new BadRequestException(
        'batchSize must be an integer between 1 and 100',
      );
    }

    return this.gmailBootstrap.run(
      (req as AuthenticatedRequest).user.id,
      accountId,
      size,
    );
  }
}
