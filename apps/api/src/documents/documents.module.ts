import { Module } from '@nestjs/common';
import { HttpModule } from '@nestjs/axios';
import { AuthModule } from '../auth/auth.module';
import { PrismaModule } from '../prisma/prisma.module';
import { DocumentsController } from './documents.controller';
import { DocumentsToolController } from './documents-tool.controller';
import { DocumentsService } from './documents.service';
import { DocumentsSearch } from './documents-search.service';
import { DocumentsAI } from './documents-ai.client';
import { DocumentStorage } from './documents-storage';
import { DocumentsWorker } from './documents-worker';
@Module({
  imports: [PrismaModule, HttpModule, AuthModule],
  controllers: [DocumentsController, DocumentsToolController],
  providers: [
    DocumentsService,
    DocumentsSearch,
    DocumentsAI,
    DocumentStorage,
    DocumentsWorker,
  ],
  exports: [DocumentsService, DocumentsSearch, DocumentStorage],
})
export class DocumentsModule {}
