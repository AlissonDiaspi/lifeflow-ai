import {
  Body,
  Controller,
  Get,
  Post,
  Patch,
  Param,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  IsEmail,
  IsString,
  MaxLength,
  MinLength,
  IsOptional,
  IsUUID,
} from 'class-validator';
import {
  JwtAuthGuard,
  type AuthenticatedRequest,
} from '../auth/guards/jwt-auth.guard';
import { GmailDraftsService } from './gmail-drafts.service';
import { SkipThrottle } from '@nestjs/throttler';
export class DraftDto {
  @IsEmail() @MaxLength(320) toAddress!: string;
  @IsString() @MinLength(1) @MaxLength(300) subject!: string;
  @IsString() @MinLength(1) @MaxLength(20000) body!: string;
  @IsOptional() @IsUUID() replyToMessageId?: string;
}
export class GenerateDraftDto {
  @IsUUID() messageId!: string;
  @IsString() @MaxLength(2000) instructions!: string;
}
@Controller('integrations/gmail')
@SkipThrottle({ auth: true })
@UseGuards(JwtAuthGuard)
export class GmailDraftsController {
  constructor(private readonly drafts: GmailDraftsService) {}
  @Get('accounts/:accountId/drafts')
  list(
    @Req() r: AuthenticatedRequest,
    @Param('accountId') id: string,
    @Query('offset') offset?: string,
  ) {
    return this.drafts.list(
      r.user.id,
      id,
      offset === undefined ? 0 : Number(offset),
    );
  }
  @Post('accounts/:accountId/drafts')
  create(
    @Req() r: AuthenticatedRequest,
    @Param('accountId') id: string,
    @Body() dto: DraftDto,
  ) {
    return this.drafts.create(r.user.id, id, dto);
  }
  @Post('accounts/:accountId/drafts/generate')
  generate(
    @Req() r: AuthenticatedRequest,
    @Param('accountId') id: string,
    @Body() dto: GenerateDraftDto,
  ) {
    return this.drafts.generate(r.user.id, id, dto.messageId, dto.instructions);
  }
  @Get('drafts/:draftId')
  get(@Req() r: AuthenticatedRequest, @Param('draftId') id: string) {
    return this.drafts.get(r.user.id, id);
  }
  @Post('drafts/:draftId/request-approval')
  approve(@Req() r: AuthenticatedRequest, @Param('draftId') id: string) {
    return this.drafts.requestApproval(r.user.id, id);
  }
  @Patch('drafts/:draftId')
  edit(
    @Req() r: AuthenticatedRequest,
    @Param('draftId') id: string,
    @Body() dto: DraftDto,
  ) {
    return this.drafts.edit(r.user.id, id, dto);
  }
  @Post('drafts/:draftId/reconcile')
  reconcile(@Req() r: AuthenticatedRequest, @Param('draftId') id: string) {
    return this.drafts.reconcile(r.user.id, id);
  }
}
