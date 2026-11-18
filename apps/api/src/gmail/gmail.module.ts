
import { Module } from '@nestjs/common';

import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../prisma/prisma.module';

import { GmailController } from './gmail.controller';
import { GmailService } from './gmail.service';
import { GmailCryptoService } from './gmail-crypto.service';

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
  ],
  exports: [
    GmailService,
  ],
})
export class GmailModule {}
