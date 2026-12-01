import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import type { AuthenticatedUser } from '../auth/types/jwt-payload';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { MemoryService } from './memory.service';
import { SkipThrottle } from '@nestjs/throttler';
import {
  CreateMemoryDto,
  UpdateMemoryDto,
  MemorySettingsDto,
  MemorySearchDto,
  ResolveMemoryDto,
} from './memory.dto';

@Controller('memories')
@SkipThrottle({ auth: true })
@UseGuards(JwtAuthGuard)
export class MemoryController {
  constructor(private readonly memories: MemoryService) {}
  @Get('settings') settings(@CurrentUser() u: AuthenticatedUser) {
    return this.memories.settings(u.id);
  }
  @Patch('settings') configure(
    @CurrentUser() u: AuthenticatedUser,
    @Body() dto: MemorySettingsDto,
  ) {
    return this.memories.configure(u.id, dto);
  }
  @Post('search') search(
    @CurrentUser() u: AuthenticatedUser,
    @Body() dto: MemorySearchDto,
  ) {
    return this.memories.search(u.id, dto.query, dto.mode);
  }
  @Post('index') index(@CurrentUser() u: AuthenticatedUser) {
    return this.memories.index(u.id);
  }
  @Post('summaries/:conversationId') summarize(
    @CurrentUser() u: AuthenticatedUser,
    @Param('conversationId') id: string,
  ) {
    return this.memories.summarize(u.id, id);
  }
  @Get() list(
    @CurrentUser() u: AuthenticatedUser,
    @Query('offset') offset?: string,
  ) {
    return this.memories.list(u.id, offset === undefined ? 0 : Number(offset));
  }
  @Post() create(
    @CurrentUser() u: AuthenticatedUser,
    @Body() dto: CreateMemoryDto,
  ) {
    return this.memories.create(u.id, dto);
  }
  @Delete() erase(@CurrentUser() u: AuthenticatedUser) {
    return this.memories.eraseAll(u.id);
  }
  @Get(':id') get(
    @CurrentUser() u: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.memories.get(u.id, id);
  }
  @Patch(':id') update(
    @CurrentUser() u: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: UpdateMemoryDto,
  ) {
    return this.memories.update(u.id, id, dto);
  }
  @Post(':id/resolve') resolve(
    @CurrentUser() u: AuthenticatedUser,
    @Param('id') id: string,
    @Body() dto: ResolveMemoryDto,
  ) {
    return this.memories.resolve(u.id, id, dto.version);
  }
  @Delete(':id') remove(
    @CurrentUser() u: AuthenticatedUser,
    @Param('id') id: string,
  ) {
    return this.memories.remove(u.id, id);
  }
}
