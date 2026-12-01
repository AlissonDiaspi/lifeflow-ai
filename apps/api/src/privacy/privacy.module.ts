import { Module } from '@nestjs/common';
import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../prisma/prisma.module';
import { GmailCryptoService } from '../gmail/gmail-crypto.service';
import { DocumentsModule } from '../documents/documents.module';
import { PrivacyController } from './privacy.controller';
import { PrivacyService } from './privacy.service';
import { PrivacyWorker } from './privacy.worker';
import { GoogleGrantRevoker } from './google-grant-revoker';
@Module({
  imports: [AuthModule, PrismaModule, DocumentsModule],
  controllers: [PrivacyController],
  providers: [
    PrivacyService,
    PrivacyWorker,
    GoogleGrantRevoker,
    GmailCryptoService,
  ],
})
export class PrivacyModule {}
