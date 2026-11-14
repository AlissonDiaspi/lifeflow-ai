import { Controller, Get } from '@nestjs/common';

import {
  AiServiceService,
  AIServiceStatus,
} from './ai-service.service';

@Controller('internal/ai-service')
export class AiServiceController {
  constructor(
    private readonly aiService: AiServiceService,
  ) {}

  @Get('status')
  async getStatus(): Promise<AIServiceStatus> {
    return this.aiService.getStatus();
  }
}