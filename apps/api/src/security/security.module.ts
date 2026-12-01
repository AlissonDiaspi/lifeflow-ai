import { Global, Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { APP_FILTER, APP_INTERCEPTOR } from '@nestjs/core';
import { PrismaModule } from '../prisma/prisma.module';
import { SecurityFilter } from './security.filter';
import { SecurityAuditInterceptor } from './security-audit.interceptor';
import { InternalHttpPolicy } from './internal-http.policy';
import { PostgresThrottler } from './postgres-throttler';
import { OperationsService } from './operations.service';
import {
  OperationsController,
  ReadinessController,
} from './operations.controller';
import { ConfigModule } from '@nestjs/config';
@Global()
@Module({
  imports: [PrismaModule, HttpModule, ConfigModule],
  controllers: [OperationsController, ReadinessController],
  providers: [
    PostgresThrottler,
    InternalHttpPolicy,
    OperationsService,
    { provide: APP_FILTER, useClass: SecurityFilter },
    { provide: APP_INTERCEPTOR, useClass: SecurityAuditInterceptor },
  ],
  exports: [PostgresThrottler],
})
export class SecurityModule {}
