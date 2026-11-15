
import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';

import { AuthModule } from '../auth/auth.module';

import { AiServiceService } from './ai-service.service';
import { AiServiceController } from './ai-service.controller';

@Module({
  imports: [
    HttpModule,
    AuthModule,
  ],

  controllers: [
    AiServiceController,
  ],

  providers: [
    AiServiceService,
  ],

  exports: [
    AiServiceService,
  ],
})
export class AiServiceModule {}
