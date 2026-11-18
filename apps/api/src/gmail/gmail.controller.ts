
import {
  Controller,
  Delete,
  Get,
  Param,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';

import type { Request } from 'express';
import { google } from 'googleapis';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import type { AuthenticatedRequest } from '../auth/guards/jwt-auth.guard';

import { GmailService } from './gmail.service';

@Controller('integrations/gmail')
export class GmailController {
  constructor(
    private readonly gmail: GmailService,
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
  disconnect(
    @Req() req: Request,
    @Param('accountId') accountId: string,
  ) {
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

  const oauth = await this.gmail.getAuthorizedClient(
    user.id,
    accountId,
  );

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
}
