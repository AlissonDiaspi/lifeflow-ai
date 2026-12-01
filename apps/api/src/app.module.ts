import { Module } from '@nestjs/common';
import { ConfigModule } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerModule, ThrottlerGuard } from '@nestjs/throttler';

import { AppController } from './app.controller';
import { AppService } from './app.service';

import { PrismaModule } from './prisma/prisma.module';
import { AiServiceModule } from './ai-service/ai-service.module';
import { UsersModule } from './users/users.module';
import { AuthModule } from './auth/auth.module';
import { ChatModule } from './chat/chat.module';
import { GmailModule } from './gmail/gmail.module';
import { MemoryModule } from './memory/memory.module';
import { DocumentsModule } from './documents/documents.module';
import { TasksModule } from './tasks/tasks.module';
import { CalendarModule } from './calendar/calendar.module';
import { AutomationsModule } from './automations/automations.module';
import { AssistantModule } from './assistant/assistant.module';
import { SecurityModule } from './security/security.module';
import { PostgresThrottler } from './security/postgres-throttler';
import { PrivacyModule } from './privacy/privacy.module';

@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true,
    }),

    SecurityModule,
    PrivacyModule,
    ThrottlerModule.forRootAsync({
      imports: [SecurityModule],
      inject: [PostgresThrottler],
      useFactory: (storage: PostgresThrottler) => ({
        storage,
        throttlers: [
          {
            name: 'default',
            ttl: 60000,
            limit: 60,
          },
          {
            name: 'auth',
            ttl: 60000,
            limit: 5,
          },
        ],
      }),
    }),

    PrismaModule,
    AiServiceModule,
    UsersModule,
    AuthModule,
    ChatModule,
    GmailModule,
    MemoryModule,
    DocumentsModule,
    TasksModule,
    CalendarModule,
    AutomationsModule,
    AssistantModule,
  ],

  controllers: [AppController],

  providers: [
    AppService,
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard,
    },
  ],
})
export class AppModule {}
