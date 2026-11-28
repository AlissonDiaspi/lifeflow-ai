import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { GmailModule } from '../gmail/gmail.module';
import { MemoryModule } from '../memory/memory.module';

import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../prisma/prisma.module';

import { ChatController } from './chat.controller';
import { ChatService } from './chat.service';

@Module({
  imports: [HttpModule, AuthModule, PrismaModule, GmailModule, MemoryModule],
  controllers: [ChatController],
  providers: [ChatService],
})
export class ChatModule {}
