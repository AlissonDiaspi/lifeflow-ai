import { Param, ParseUUIDPipe, HttpCode } from '@nestjs/common';
import {
  Controller,
  Get,
  Post,
  Headers,
  UnauthorizedException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';
import { firstValueFrom } from 'rxjs';
import { PrismaService } from '../prisma/prisma.service';
import { secureEqual } from '../gmail/gmail-tool.controller';
import { OperationsService } from './operations.service';
@Controller('health')
@SkipThrottle({ default: true, auth: true })
export class ReadinessController {
  constructor(
    private readonly prisma: PrismaService,
    private readonly http: HttpService,
    private readonly config: ConfigService,
  ) {}
  @Get('live') live() {
    return { status: 'ok', service: 'lifeflow-api' };
  }
  @Get('ready') async ready() {
    try {
      await this.prisma.$queryRaw`SELECT 1`;
      const base = this.config.getOrThrow<string>('AI_SERVICE_URL');
      await firstValueFrom(
        this.http.get(base + '/internal/ready', {
          timeout: 2500,
          headers: {
            'X-Internal-API-Key': this.config.getOrThrow<string>(
              'AI_SERVICE_INTERNAL_API_KEY',
            ),
          },
        }),
      );
      return { status: 'ready' };
    } catch {
      throw new ServiceUnavailableException('Dependencies unavailable');
    }
  }
}
@Controller('internal/operations')
@SkipThrottle({ auth: true })
export class OperationsController {
  constructor(
    private readonly operations: OperationsService,
    private readonly config: ConfigService,
  ) {}
  private authorize(key: string | undefined) {
    const expected = this.config.getOrThrow<string>(
      'AI_SERVICE_INTERNAL_API_KEY',
    );
    if (!key || !expected || !secureEqual(key, expected))
      throw new UnauthorizedException();
  }
  @Get('metrics') metrics(@Headers('x-internal-api-key') key?: string) {
    this.authorize(key);
    return this.operations.snapshot();
  }
  @Get('account-deletions') deletions(
    @Headers('x-internal-api-key') key?: string,
  ) {
    this.authorize(key);
    return this.operations.deletions();
  }
  @Post('account-deletions/:id/retry') @HttpCode(202) retry(
    @Headers('x-internal-api-key') key: string | undefined,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    this.authorize(key);
    return this.operations.retryDeletion(id);
  }
  @Post('maintenance') maintenance(
    @Headers('x-internal-api-key') key?: string,
  ) {
    this.authorize(key);
    return this.operations.maintenance();
  }
}
