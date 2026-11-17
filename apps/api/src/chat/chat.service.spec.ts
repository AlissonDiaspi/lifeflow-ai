
import {
  ConflictException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { of, throwError } from 'rxjs';

import { ChatService } from './chat.service';
import { PrismaService } from '../prisma/prisma.service';
import { HttpService } from '@nestjs/axios';
import { ConfigService } from '@nestjs/config';

describe('ChatService — HITL', () => {
  const conversationId = 'conversation-1';
  const approvalId = 'approval-1';
  const userId = 'user-1';

  let service: ChatService;
  let prisma: any;
  let http: any;

  const approval = {
    id: approvalId,
    conversationId,
    interruptId: 'interrupt-1',
    toolName: 'simulate_sensitive_action',
    toolIndex: 0,
    arguments: {
      description: 'Teste de aprovação humana',
    },
    status: 'PENDING',
    decisionApproved: null,
  };

  beforeEach(() => {
    prisma = {
      toolApproval: {
        findFirst: jest.fn(),
        findUniqueOrThrow: jest.fn(),
        updateMany: jest.fn(),
        update: jest.fn(),
        create: jest.fn(),
      },
      chatMessage: {
        create: jest.fn(),
      },
      conversation: {
        update: jest.fn(),
      },
    };

    prisma.$transaction = jest.fn(
      async (callback: (tx: any) => Promise<any>) =>
        callback(prisma),
    );

    http = {
      post: jest.fn(),
    };

    const config = {
      getOrThrow: jest.fn((key: string) =>
        key === 'AI_SERVICE_URL'
          ? 'http://127.0.0.1:8000'
          : 'test-internal-key',
      ),
    };

    service = new ChatService(
      prisma as PrismaService,
      http as HttpService,
      config as unknown as ConfigService,
    );

    prisma.toolApproval.findFirst.mockResolvedValue(approval);

    prisma.toolApproval.updateMany.mockResolvedValue({
      count: 1,
    });

    prisma.toolApproval.update.mockImplementation(
      async ({ data }: any) => ({
        ...approval,
        ...data,
      }),
    );

    prisma.toolApproval.findUniqueOrThrow.mockResolvedValue({
      ...approval,
      status: 'APPROVED',
      decisionApproved: true,
    });

    prisma.chatMessage.create.mockImplementation(
      async ({ data }: any) => ({
        id: 'message-1',
        ...data,
      }),
    );

    prisma.conversation.update.mockResolvedValue({
      id: conversationId,
    });
  });

  it('registra rejeição e encaminha approved=false ao serviço Python', async () => {
    http.post.mockReturnValue(
      of({
        data: {
          conversation_id: conversationId,
          reply: 'Ação rejeitada pelo usuário.',
          model: 'test-model',
          status: 'completed',
          pending_approval: null,
        },
      }),
    );

    const result = await service.decideApproval(
      userId,
      approvalId,
      { approved: false },
    );

    expect(
      prisma.toolApproval.updateMany,
    ).toHaveBeenCalledWith({
      where: {
        id: approvalId,
        status: 'PENDING',
      },
      data: {
        status: 'PROCESSING',
        decisionApproved: false,
      },
    });

    expect(http.post).toHaveBeenCalledWith(
      'http://127.0.0.1:8000/internal/chat/approvals',
      {
        conversation_id: conversationId,
        interrupt_id: 'interrupt-1',
        approved: false,
      },
      expect.any(Object),
    );

    expect(result.approval.status).toBe('REJECTED');
  });

  it('bloqueia segunda decisão sem chamar o Python', async () => {
    prisma.toolApproval.updateMany.mockResolvedValue({
      count: 0,
    });

    await expect(
      service.decideApproval(
        userId,
        approvalId,
        { approved: true },
      ),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(http.post).not.toHaveBeenCalled();
  });

  it('bloqueia recuperação sem aprovação positiva registrada', async () => {
    prisma.toolApproval.findFirst.mockResolvedValue(null);

    await expect(
      service.recoverApproval(userId, approvalId),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(http.post).not.toHaveBeenCalled();
  });

  it('recupera resposta usando /recover, sem reenviar a aprovação', async () => {
    prisma.toolApproval.findFirst.mockResolvedValue({
      ...approval,
      status: 'FAILED',
      decisionApproved: true,
    });

    http.post.mockReturnValue(
      of({
        data: {
          conversation_id: conversationId,
          reply: 'A ação autorizada foi executada.',
          model: 'test-model',
          status: 'completed',
          pending_approval: null,
        },
      }),
    );

    const result = await service.recoverApproval(
      userId,
      approvalId,
    );

    expect(http.post).toHaveBeenCalledTimes(1);

    expect(http.post).toHaveBeenCalledWith(
      'http://127.0.0.1:8000/internal/chat/recover',
      {
        conversation_id: conversationId,
        interrupt_id: 'interrupt-1',
        tool_name: 'simulate_sensitive_action',
        tool_index: 0,
      },
      expect.any(Object),
    );

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);

    expect(
      prisma.toolApproval.updateMany,
    ).toHaveBeenCalledWith({
      where: {
        id: approvalId,
        status: 'PROCESSING',
        decisionApproved: true,
      },
      data: {
        status: 'APPROVED',
        decidedAt: expect.any(Date),
      },
    });

    expect(
      prisma.toolApproval.findUniqueOrThrow,
    ).toHaveBeenCalledWith({
      where: {
        id: approvalId,
      },
    });

    expect(prisma.chatMessage.create).toHaveBeenCalledTimes(1);

    expect(prisma.chatMessage.create).toHaveBeenCalledWith({
      data: {
        conversationId,
        role: 'ASSISTANT',
        content: 'A ação autorizada foi executada.',
        model: 'test-model',
      },
    });

    expect(result.approval.status).toBe('APPROVED');
    expect(result.status).toBe('completed');
  });

  it('mantém decisão positiva registrada quando a IA falha', async () => {
    http.post.mockReturnValue(
      throwError(() => new Error('LLM quota exhausted')),
    );

    await expect(
      service.decideApproval(
        userId,
        approvalId,
        { approved: true },
      ),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(
      prisma.toolApproval.updateMany,
    ).toHaveBeenNthCalledWith(1, {
      where: {
        id: approvalId,
        status: 'PENDING',
      },
      data: {
        status: 'PROCESSING',
        decisionApproved: true,
      },
    });

    expect(
      prisma.toolApproval.updateMany,
    ).toHaveBeenNthCalledWith(2, {
      where: {
        id: approvalId,
        status: 'PROCESSING',
      },
      data: {
        status: 'FAILED',
      },
    });
  });

  it('impede recuperação duplicada quando a aprovação já está em processamento', async () => {
    prisma.toolApproval.findFirst.mockResolvedValue({
      ...approval,
      status: 'FAILED',
      decisionApproved: true,
    });

    prisma.toolApproval.updateMany.mockResolvedValue({
      count: 0,
    });

    await expect(
      service.recoverApproval(userId, approvalId),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(http.post).not.toHaveBeenCalled();
    expect(prisma.chatMessage.create).not.toHaveBeenCalled();
  });

  it('restaura FAILED quando o serviço Python falha na recuperação', async () => {
    prisma.toolApproval.findFirst.mockResolvedValue({
      ...approval,
      status: 'FAILED',
      decisionApproved: true,
    });

    http.post.mockReturnValue(
      throwError(() => new Error('Recovery unavailable')),
    );

    await expect(
      service.recoverApproval(userId, approvalId),
    ).rejects.toBeInstanceOf(ServiceUnavailableException);

    expect(http.post).toHaveBeenCalledTimes(1);

    expect(
      prisma.toolApproval.updateMany,
    ).toHaveBeenCalledWith({
      where: {
        id: approvalId,
        status: 'PROCESSING',
        decisionApproved: true,
      },
      data: {
        status: 'FAILED',
      },
    });

    expect(prisma.chatMessage.create).not.toHaveBeenCalled();
  });
});
