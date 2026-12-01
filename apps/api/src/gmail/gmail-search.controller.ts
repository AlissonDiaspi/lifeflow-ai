import {
  Controller,
  Get,
  Post,
  Param,
  Query,
  Body,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  Max,
  Min,
  MaxLength,
  MinLength,
  IsISO8601,
} from 'class-validator';
import { Type } from 'class-transformer';
import { SkipThrottle } from '@nestjs/throttler';
import {
  JwtAuthGuard,
  type AuthenticatedRequest,
} from '../auth/guards/jwt-auth.guard';
import { GmailSearchService } from './gmail-search.service';
import { CATEGORIES, PRIORITIES } from './gmail-analysis.contract';

export class SearchDto {
  @IsString() @MinLength(1) @MaxLength(1000) q!: string;
  @IsOptional() @IsIn(['text', 'semantic', 'hybrid']) mode?:
    'text' | 'semantic' | 'hybrid';
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(20) limit?: number;
  @IsOptional() @IsIn(CATEGORIES) category?: string;
  @IsOptional() @IsIn(PRIORITIES) priority?: string;
  @IsOptional() @IsString() @MaxLength(320) sender?: string;
  @IsOptional() @IsISO8601() after?: string;
  @IsOptional() @IsISO8601() before?: string;
}
@Controller('integrations/gmail/accounts/:accountId')
@SkipThrottle({ auth: true })
@UseGuards(JwtAuthGuard)
export class GmailSearchController {
  constructor(private readonly searcher: GmailSearchService) {}
  @Get('search')
  search(
    @Req() req: AuthenticatedRequest,
    @Param('accountId') id: string,
    @Query() query: SearchDto,
  ) {
    return this.searcher.search(req.user.id, id, query.q, query);
  }
  @Post('ask')
  ask(
    @Req() req: AuthenticatedRequest,
    @Param('accountId') id: string,
    @Body() body: SearchDto,
  ) {
    return this.searcher.answer(req.user.id, id, body.q);
  }
}
