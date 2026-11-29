import {
  Controller,
  UseGuards,
  Get,
  Post,
  Patch,
  Param,
  Query,
  Body,
  HttpCode,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/types/jwt-payload';
import { AutomationsService, AUTOMATION_LIMITS } from './automations.service';
import {
  AutomationCreateDto,
  AutomationToggleDto,
  AutomationRunDto,
  AutomationDecisionDto,
  AutomationRecheckDto,
} from './automation.dto';
import { utcDay } from './automation-time';

@Controller('automations')
@UseGuards(JwtAuthGuard)
@SkipThrottle({ auth: true })
export class AutomationsController {
  constructor(readonly service: AutomationsService) {}
  @Get('limits') async limits(@CurrentUser() user: AuthenticatedUser) {
    return {
      limits: AUTOMATION_LIMITS,
      dayTimezone: 'UTC',
      usage: await this.service.prisma.automationUsage.findUnique({
        where: { userId_day: { userId: user.id, day: utcDay(new Date()) } },
      }),
    };
  }
  @Get('rules') list(@CurrentUser() user: AuthenticatedUser) {
    return this.service.list(user.id);
  }
  @Post('rules') create(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: AutomationCreateDto,
  ) {
    return this.service.create(user.id, dto);
  }
  @Patch('rules/:id') toggle(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: AutomationToggleDto,
  ) {
    return this.service.toggle(user.id, id, dto.enabled);
  }
  @Post('rules/:id/run') @HttpCode(202) run(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: AutomationRunDto,
  ) {
    return this.service.manual(user.id, id, dto.idempotencyKey);
  }
  @Post('rules/:id/recheck') @HttpCode(202) recheck(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: AutomationRecheckDto,
  ) {
    return this.service.recheck(user.id, id, dto.sourceId);
  }
  @Get('runs') history(
    @CurrentUser() user: AuthenticatedUser,
    @Query('offset') offset?: string,
  ) {
    return this.service.history(
      user.id,
      offset === undefined ? 0 : Number(offset),
    );
  }
  @Get('runs/:id') status(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.service.run(user.id, id);
  }
  @Post('runs/:id/cancel') @HttpCode(200) cancel(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.service.cancel(user.id, id);
  }
  @Post('runs/:id/decision') @HttpCode(200) decide(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: AutomationDecisionDto,
  ) {
    return this.service.decide(user.id, id, dto.approved);
  }
  @Get('notifications') notices(@CurrentUser() user: AuthenticatedUser) {
    return this.service.notices(user.id);
  }
  @Patch('notifications/:id/read') read(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.service.read(user.id, id);
  }
}
