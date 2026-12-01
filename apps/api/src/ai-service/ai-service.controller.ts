import { Controller, Get, UseGuards } from '@nestjs/common';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { SkipThrottle } from '@nestjs/throttler';

import { AiServiceService, type AIServiceStatus } from './ai-service.service';

@Controller('internal/ai-service')
@SkipThrottle({ auth: true })
export class AiServiceController {
  constructor(private readonly aiService: AiServiceService) {}

  @Get('status')
  @UseGuards(JwtAuthGuard)
  async getStatus(): Promise<AIServiceStatus> {
    return this.aiService.getStatus();
  }
}
