import {
  Controller,
  UseGuards,
  UseInterceptors,
  UploadedFile,
  Get,
  Post,
  Delete,
  Param,
  Query,
  Body,
  Res,
  StreamableFile,
  HttpCode,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { SkipThrottle } from '@nestjs/throttler';
import { memoryStorage } from 'multer';
import type { Response } from 'express';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/types/jwt-payload';
import { MAX_DOCUMENT_BYTES } from './documents-storage';
import { DocumentsService } from './documents.service';
import { DocumentsSearch } from './documents-search.service';
import { DocumentQueryDto, CompareDocumentsDto } from './documents.dto';

const upload = FileInterceptor('file', {
  storage: memoryStorage(),
  limits: { fileSize: MAX_DOCUMENT_BYTES, files: 1, fields: 0, parts: 1 },
});
@Controller('documents')
@SkipThrottle({ auth: true })
@UseGuards(JwtAuthGuard)
export class DocumentsController {
  constructor(
    private readonly documents: DocumentsService,
    private readonly search: DocumentsSearch,
  ) {}
  @Post()
  @HttpCode(202)
  @UseInterceptors(upload)
  upload(
    @CurrentUser() user: AuthenticatedUser,
    @UploadedFile() file: Express.Multer.File,
  ) {
    return this.documents.upload(user.id, file);
  }
  @Get() list(
    @CurrentUser() user: AuthenticatedUser,
    @Query('offset') offset?: string,
  ) {
    return this.documents.list(
      user.id,
      offset === undefined ? 0 : Number(offset),
    );
  }
  @Post('index') index(@CurrentUser() user: AuthenticatedUser) {
    return this.search.index(user.id);
  }
  @Get('deletions')
  deletions(@CurrentUser() user: AuthenticatedUser) {
    return this.documents.deletions(user.id);
  }
  @Post('search') find(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: DocumentQueryDto,
  ) {
    return this.search.search(user.id, dto.query, dto.mode, dto.documentIds);
  }
  @Post('ask') ask(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: DocumentQueryDto,
  ) {
    return this.search.answer(user.id, dto.query, dto.documentIds);
  }
  @Post('compare') compare(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: CompareDocumentsDto,
  ) {
    return this.search.answer(user.id, dto.query, dto.documentIds, true);
  }
  @Get(':id') get(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.documents.get(user.id, id);
  }
  @Get(':id/chunks') chunks(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Query('offset') offset?: string,
  ) {
    return this.documents.chunks(
      user.id,
      id,
      offset === undefined ? 0 : Number(offset),
    );
  }
  @Post(':id/versions')
  @HttpCode(202)
  @UseInterceptors(upload)
  version(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @UploadedFile() file: Express.Multer.File,
  ) {
    return this.documents.upload(user.id, file, id);
  }
  @Get(':id/versions/:version/download')
  async download(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
    @Param('version') version: string,
    @Res({ passthrough: true }) response: Response,
  ) {
    const file = await this.documents.download(user.id, id, Number(version));
    response.setHeader('X-Content-Type-Options', 'nosniff');
    return new StreamableFile(file.data, {
      type: 'application/octet-stream',
      disposition:
        "attachment; filename*=UTF-8''" + encodeURIComponent(file.filename),
      length: file.data.length,
    });
  }
  @Post(':id/reprocess') @HttpCode(202) reprocess(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.documents.reprocess(user.id, id);
  }
  @Post(':id/retry-index') @HttpCode(202) retry(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.search.retryIndex(user.id, id);
  }
  @Post(':id/analyze') analyze(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.search.analyze(user.id, id);
  }
  @Delete(':id') @HttpCode(202) remove(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.documents.remove(user.id, id);
  }
}
