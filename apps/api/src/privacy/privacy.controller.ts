import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { SkipThrottle } from '@nestjs/throttler';
import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';
import { DeleteAccountDto } from './privacy.dto';
import { PrivacyService } from './privacy.service';
@Controller('account')
@UseGuards(JwtAuthGuard)
@SkipThrottle({ auth: true })
export class PrivacyController {
  constructor(private readonly privacy: PrivacyService) {}
  @Get('sessions') sessions(@CurrentUser() user: { id: string }) {
    return this.privacy.sessions(user.id);
  }
  @Delete('sessions/:id') session(
    @CurrentUser() user: { id: string },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.privacy.revokeSession(user.id, id);
  }
  @Post('deletion') @HttpCode(202) deletion(
    @CurrentUser() user: { id: string },
    @Body() dto: DeleteAccountDto,
  ) {
    return this.privacy.requestDeletion(user.id, dto);
  }
}
