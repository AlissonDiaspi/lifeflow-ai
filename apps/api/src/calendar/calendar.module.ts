import { Module } from '@nestjs/common';
import { PrismaModule } from '../prisma/prisma.module';
import { AuthModule } from '../auth/auth.module';
import { GmailCryptoService } from '../gmail/gmail-crypto.service';
import { CalendarOAuth } from './calendar-oauth.service';
import { CalendarAuthController } from './calendar-auth.controller';
import { CalendarProvider } from './calendar-provider';
import { CalendarQuery } from './calendar-query.service';
import { CalendarCommands } from './calendar-commands.service';
import { CalendarSyncWorker } from './calendar-sync.worker';
import { CalendarController } from './calendar.controller';
import { CalendarToolsController } from './calendar-tools.controller';
@Module({
  imports: [PrismaModule, AuthModule],
  controllers: [
    CalendarAuthController,
    CalendarController,
    CalendarToolsController,
  ],
  providers: [
    CalendarOAuth,
    GmailCryptoService,
    CalendarProvider,
    CalendarQuery,
    CalendarCommands,
    CalendarSyncWorker,
  ],
  exports: [CalendarOAuth, CalendarQuery, CalendarCommands],
})
export class CalendarModule {}
