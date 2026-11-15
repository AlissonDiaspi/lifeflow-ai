
import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';

import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../prisma/prisma.module';

import { ChatController } from './chat.controller';
import { ChatService } from './chat.service';

@Module({
  imports: [
    HttpModule,
    AuthModule,
    PrismaModule,
  ],
  controllers: [
    ChatController,
  ],
  providers: [
    ChatService,
  ],
})
export class ChatModule {}
