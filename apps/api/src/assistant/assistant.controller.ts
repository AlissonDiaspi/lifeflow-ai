import { Controller, UseGuards, Post, Body, HttpCode } from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { IsOptional, IsString, Matches } from 'class-validator';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/types/jwt-payload';
import { CentralPlanner } from './central-planner.service';
export class CentralPlanDto {
  @IsOptional() @IsString() @Matches(/^\d{4}-\d{2}-\d{2}$/) day?: string;
}
@Controller('assistant')
@UseGuards(JwtAuthGuard)
@SkipThrottle({ auth: true })
export class AssistantController {
  constructor(readonly planner: CentralPlanner) {}
  @Post('plan') @HttpCode(200) plan(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CentralPlanDto,
  ) {
    return this.planner.prepare(user.id, dto.day);
  }
}
