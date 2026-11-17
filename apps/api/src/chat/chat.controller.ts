
import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';

import { ChatService } from './chat.service';
import { SendMessageDto } from './dto/send-message.dto';
import { DecideApprovalDto } from './dto/decide-approval.dto';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';

import type { AuthenticatedUser } from '../auth/types/jwt-payload';

@Controller('chat')
@UseGuards(JwtAuthGuard)
export class ChatController {
  constructor(
    private readonly chatService: ChatService,
  ) {}

  @Post('messages')
  async sendMessage(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: SendMessageDto,
  ) {
    return this.chatService.sendMessage(
      user.id,
      dto,
    );
  }

  @Get('conversations')
  async listConversations(
    @CurrentUser() user: AuthenticatedUser,
  ) {
    return this.chatService.listConversations(
      user.id,
    );
  }

  @Get('conversations/:id')
  async getConversation(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.chatService.getConversation(
      user.id,
      id,
    );
  }

  @Post('approvals/:id/decision')
  async decideApproval(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DecideApprovalDto,
  ) {
    return this.chatService.decideApproval(
      user.id,
      id,
      dto,
    );
  }
 @Post('approvals/:id/recover')
recoverApproval(
  @CurrentUser() user: { id: string },
  @Param('id', ParseUUIDPipe) id: string,
) {
  return this.chatService.recoverApproval(user.id, id);
}
}
