import {
  Controller,
  Get,
  Post,
  Param,
  Req,
  UseGuards,
  HttpCode,
  Query,
} from '@nestjs/common';
import {
  JwtAuthGuard,
  type AuthenticatedRequest,
} from '../auth/guards/jwt-auth.guard';
import { GmailProcessingService } from './gmail-processing.service';
import { IsIn, IsOptional, IsUUID } from 'class-validator';
import { SkipThrottle } from '@nestjs/throttler';
export class ProcessingRequestDto {
  @IsOptional() @IsUUID() cursor?: string;
  @IsOptional() @IsIn(['true', 'false']) retryFailed?: 'true' | 'false';
}

@Controller('integrations/gmail/accounts/:accountId')
@SkipThrottle({ auth: true })
@UseGuards(JwtAuthGuard)
export class GmailIntelligenceController {
  constructor(private readonly processing: GmailProcessingService) {}
  @Post('processing')
  @HttpCode(202)
  request(
    @Req() req: AuthenticatedRequest,
    @Param('accountId') account: string,
    @Query() query: ProcessingRequestDto,
  ) {
    return this.processing.request(req.user.id, account, {
      cursor: query.cursor,
      retryFailed: query.retryFailed === 'true',
    });
  }
  @Get('processing/status')
  status(
    @Req() req: AuthenticatedRequest,
    @Param('accountId') account: string,
  ) {
    return this.processing.status(req.user.id, account);
  }
}
