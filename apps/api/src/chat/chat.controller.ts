import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
  Res,
  Query,
} from '@nestjs/common';
import type { Response } from 'express';
import { SkipThrottle } from '@nestjs/throttler';

import { ChatService } from './chat.service';
import { SendMessageDto } from './dto/send-message.dto';
import { ChatPageDto } from './dto/chat-page.dto';
import { DecideApprovalDto } from './dto/decide-approval.dto';

import { JwtAuthGuard } from '../auth/guards/jwt-auth.guard';
import { CurrentUser } from '../auth/decorators/current-user.decorator';

import type { AuthenticatedUser } from '../auth/types/jwt-payload';

@Controller('chat')
@UseGuards(JwtAuthGuard)
@SkipThrottle({ auth: true })
export class ChatController {
  constructor(private readonly chatService: ChatService) {}

  @Post('messages')
  async sendMessage(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: SendMessageDto,
  ) {
    return this.chatService.sendMessage(user.id, dto);
  }

  @Post('messages/stream')
  async stream(
    @CurrentUser() user: AuthenticatedUser,
    @Body() dto: SendMessageDto,
    @Res() response: Response,
  ) {
    response.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
    response.setHeader('Cache-Control', 'no-cache');
    response.setHeader('X-Accel-Buffering', 'no');
    response.flushHeaders();
    let connected = true;
    response.on('close', () => {
      connected = false;
    });
    const emit = (event: string, data: unknown) => {
      if (connected)
        response.write(
          'event: ' + event + '\ndata: ' + JSON.stringify(data) + '\n\n',
        );
    };
    const timer = setInterval(() => {
      if (connected) response.write(': heartbeat\n\n');
    }, 5000);
    timer.unref();
    try {
      const result = await this.chatService.sendMessage(
        user.id,
        dto,
        (progress) => emit('progress', progress),
      );
      emit('result', result);
    } catch {
      emit('error', {
        code: 'CHAT_EXECUTION_FAILED',
        message: 'Consulte a execução antes de repetir o pedido.',
      });
    } finally {
      clearInterval(timer);
      if (connected) response.end();
    }
  }

  @Get('executions/by-request/:requestId') executionByRequest(
    @CurrentUser() user: AuthenticatedUser,
    @Param('requestId', ParseUUIDPipe) requestId: string,
  ) {
    return this.chatService.getExecutionByRequest(user.id, requestId);
  }
  @Get('executions/:id') execution(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.chatService.getExecution(user.id, id);
  }
  @Post('executions/:id/recover') recoverExecution(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.chatService.recoverExecution(user.id, id);
  }
  @Post('executions/:id/abandon') abandonExecution(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.chatService.abandonExecution(user.id, id);
  }

  @Get('conversations')
  async listConversations(
    @CurrentUser() user: AuthenticatedUser,
    @Query() page: ChatPageDto,
  ) {
    return this.chatService.listConversations(user.id, page.offset);
  }

  @Get('approvals')
  listApprovals(
    @CurrentUser() user: AuthenticatedUser,
    @Query() page: ChatPageDto,
  ) {
    return this.chatService.listApprovals(user.id, page.offset);
  }

  @Get('conversations/:id')
  async getConversation(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Query() page: ChatPageDto,
  ) {
    return this.chatService.getConversation(user.id, id, page.offset);
  }

  @Post('approvals/:id/decision')
  async decideApproval(
    @CurrentUser() user: AuthenticatedUser,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: DecideApprovalDto,
  ) {
    return this.chatService.decideApproval(user.id, id, dto);
  }
  @Post('approvals/:id/recover')
  recoverApproval(
    @CurrentUser() user: { id: string },
    @Param('id', ParseUUIDPipe) id: string,
  ) {
    return this.chatService.recoverApproval(user.id, id);
  }
}
