import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { GmailModule } from '../gmail/gmail.module';
import { MemoryModule } from '../memory/memory.module';
import { TasksModule } from '../tasks/tasks.module';
import { CalendarModule } from '../calendar/calendar.module';
import { AutomationsModule } from '../automations/automations.module';

import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../prisma/prisma.module';

import { ChatController } from './chat.controller';
import { ChatService } from './chat.service';
import { ChatExecutions } from './chat-executions.service';

@Module({
  imports: [
    HttpModule,
    AuthModule,
    PrismaModule,
    GmailModule,
    MemoryModule,
    TasksModule,
    CalendarModule,
    AutomationsModule,
  ],
  controllers: [ChatController],
  providers: [ChatService, ChatExecutions],
})
export class ChatModule {}
