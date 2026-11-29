import {
  Controller,
  Get,
  Delete,
  Param,
  Query,
  UseGuards,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/types/jwt-payload';
import { CalendarOAuth } from './calendar-oauth.service';
@Controller('integrations/calendar')
@SkipThrottle({ auth: true })
export class CalendarAuthController {
  constructor(private readonly oauth: CalendarOAuth) {}
  @Get('connect') @UseGuards(JwtAuthGuard) connect(
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.oauth.connect(user.id);
  }
  @Get('callback') callback(
    @Query('state') state?: string,
    @Query('code') code?: string,
    @Query('error') error?: string,
  ) {
    return this.oauth.callback(state, code, error);
  }
  @Get('accounts') @UseGuards(JwtAuthGuard) accounts(
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.oauth.accounts(user.id);
  }
  @Delete('accounts/:id') @UseGuards(JwtAuthGuard) disconnect(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.oauth.disconnect(user.id, id);
  }
}
