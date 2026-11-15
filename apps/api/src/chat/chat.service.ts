
import {
  Injectable,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpService } from '@nestjs/axios';
import { firstValueFrom } from 'rxjs';

import { PrismaService } from '../prisma/prisma.service';
import { SendMessageDto } from './dto/send-message.dto';

interface AIChatResponse {
  conversation_id: string;
  reply: string;
  model: string;
}

@Injectable()
export class ChatService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly http: HttpService,
    private readonly config: ConfigService,
  ) {}

  async sendMessage(userId: string, dto: SendMessageDto) {
    let conversationId = dto.conversationId;

    if (conversationId) {
      const conversation =
        await this.prisma.conversation.findFirst({
          where: {
            id: conversationId,
            userId,
          },
        });

      if (!conversation) {
        throw new NotFoundException(
          'Conversation not found',
        );
      }
    }

    const history = conversationId
      ? await this.prisma.chatMessage.findMany({
          where: {
            conversationId,
          },
          orderBy: [
            { createdAt: 'asc' },
            { id: 'asc' },
          ],
        })
      : [];

    const messages = [
      ...history.map((message) => ({
        role:
          message.role === 'USER'
            ? 'user'
            : 'assistant',
        content: message.content,
      })),
      {
        role: 'user',
        content: dto.message,
      },
    ];

    let aiResponse: AIChatResponse;

    try {
      const baseUrl =
        this.config.getOrThrow<string>(
          'AI_SERVICE_URL',
        );

      const apiKey =
        this.config.getOrThrow<string>(
          'AI_SERVICE_INTERNAL_API_KEY',
        );

      const response = await firstValueFrom(
        this.http.post<AIChatResponse>(
          `${baseUrl}/internal/chat/`,
          {
            conversation_id: conversationId ?? null,
            messages,
          },
          {
            headers: {
              'x-internal-api-key': apiKey,
            },
            timeout: 60000,
          },
        ),
      );

      aiResponse = response.data;
    } catch {
      throw new ServiceUnavailableException(
        'AI service is temporarily unavailable',
      );
    }

    if (
      !aiResponse.reply ||
      !aiResponse.model
    ) {
      throw new ServiceUnavailableException(
        'Invalid AI response',
      );
    }

    if (!conversationId) {
      const conversation =
        await this.prisma.conversation.create({
          data: {
            userId,
            title: dto.message.slice(0, 100),
          },
        });

      conversationId = conversation.id;
    }

    const savedMessages =
      await this.prisma.$transaction([
        this.prisma.chatMessage.create({
          data: {
            conversationId,
            role: 'USER',
            content: dto.message,
          },
        }),
        this.prisma.chatMessage.create({
          data: {
            conversationId,
            role: 'ASSISTANT',
            content: aiResponse.reply,
            model: aiResponse.model,
          },
        }),
        this.prisma.conversation.update({
          where: {
            id: conversationId,
          },
          data: {
            updatedAt: new Date(),
          },
        }),
      ]);

    return {
      conversationId,
      userMessage: savedMessages[0],
      assistantMessage: savedMessages[1],
    };
  }

  async listConversations(userId: string) {
    return this.prisma.conversation.findMany({
      where: { userId },
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true,
        title: true,
        createdAt: true,
        updatedAt: true,
      },
    });
  }

  async getConversation(
    userId: string,
    conversationId: string,
  ) {
    const conversation =
      await this.prisma.conversation.findFirst({
        where: {
          id: conversationId,
          userId,
        },
        include: {
          messages: {
            orderBy: [
              { createdAt: 'asc' },
              { id: 'asc' },
            ],
          },
        },
      });

    if (!conversation) {
      throw new NotFoundException(
        'Conversation not found',
      );
    }

    return conversation;
  }
}
