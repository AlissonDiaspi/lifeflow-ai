
import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../prisma/prisma.module';

import { GmailController } from './gmail.controller';
import { GmailService } from './gmail.service';
import { GmailCryptoService } from './gmail-crypto.service';
import { GmailReaderService } from './gmail-reader.service';
import { GmailNormalizerService } from './gmail-normalizer.service';
import { GmailSyncService } from './gmail-sync.service';
import { GmailBootstrapService } from './gmail-bootstrap.service';

@Module({
  imports: [
    AuthModule,
    PrismaModule,
  ],
  controllers: [
    GmailController,
  ],
  providers: [
    GmailService,
    GmailCryptoService,
    GmailReaderService,
    GmailNormalizerService,
    GmailSyncService,
    GmailBootstrapService
  ],
  exports: [
    GmailService,
  ],
})
export class GmailModule {}
