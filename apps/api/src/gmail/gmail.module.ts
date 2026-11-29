import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { CalendarModule } from '../calendar/calendar.module';
import { GmailSearchService } from './gmail-search.service';
import { GmailSearchController } from './gmail-search.controller';
import { GmailMailboxService } from './gmail-mailbox.service';
import { GmailDraftsService } from './gmail-drafts.service';
import { GmailSenderService } from './gmail-sender.service';
import { GmailDraftsController } from './gmail-drafts.controller';
import { GmailToolController } from './gmail-tool.controller';
import { GmailDashboardService } from './gmail-dashboard.service';
import { GmailMailboxController } from './gmail-mailbox.controller';
import { GmailIntelligenceClient } from './gmail-intelligence-client.service';
import { GmailProcessingService } from './gmail-processing.service';
import { GmailIntelligenceController } from './gmail-intelligence.controller';

import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../prisma/prisma.module';

import { GmailController } from './gmail.controller';
import { GmailService } from './gmail.service';
import { GmailCryptoService } from './gmail-crypto.service';
import { GmailReaderService } from './gmail-reader.service';
import { GmailNormalizerService } from './gmail-normalizer.service';
import { GmailSyncService } from './gmail-sync.service';
import { GmailBootstrapService } from './gmail-bootstrap.service';
import { GmailSyncEngine } from './gmail-sync-engine.service';
import { GmailSyncWorker } from './gmail-sync-worker.service';

@Module({
  imports: [AuthModule, PrismaModule, HttpModule, CalendarModule],
  controllers: [
    GmailController,
    GmailIntelligenceController,
    GmailSearchController,
    GmailDraftsController,
    GmailToolController,
    GmailMailboxController,
  ],
  providers: [
    GmailService,
    GmailCryptoService,
    GmailReaderService,
    GmailNormalizerService,
    GmailSyncService,
    GmailBootstrapService,
    GmailSyncEngine,
    GmailSyncWorker,
    GmailIntelligenceClient,
    GmailProcessingService,
    GmailSearchService,
    GmailMailboxService,
    GmailDraftsService,
    GmailSenderService,
    GmailDashboardService,
  ],
  exports: [GmailService, GmailDraftsService],
})
export class GmailModule {}
