
import {
  BadGatewayException,
  ConflictException,
} from '@nestjs/common';

import { GmailSyncService } from './gmail-sync.service';
import { GmailReaderService } from './gmail-reader.service';
import { GmailNormalizerService } from './gmail-normalizer.service';
import { PrismaService } from '../prisma/prisma.service';

describe('GmailSyncService', () => {
  let service: GmailSyncService;

  const userId = 'user-123';
  const accountId = 'account-456';

  const normalizedMessage = {
    gmailMessageId: 'message-1',
    gmailThreadId: 'gmail-thread-1',
    internetMessageId: null,
    subject: 'Teste',
    fromAddress: 'sender@example.com',
    fromName: 'Sender',
    toAddresses: ['receiver@example.com'],
    ccAddresses: [],
    bccAddresses: [],
    replyToAddress: null,
    snippet: 'Mensagem de teste',
    bodyText: 'Conteúdo da mensagem',
    bodyHtml: null,
    labelIds: ['INBOX', 'UNREAD'],
    gmailHistoryId: '100',
    internalDate: new Date('2026-11-18T12:00:00Z'),
    sentAt: new Date('2026-11-18T12:00:00Z'),
    receivedAt: new Date('2026-11-18T12:00:00Z'),
    sizeEstimate: 100,
    hasAttachments: false,
    isUnread: true,
    isStarred: false,
    isImportant: false,
  };

  const prisma = {
    gmailAccount: {
      findFirst: jest.fn(),
    },
    gmailSyncState: {
      upsert: jest.fn(),
      updateMany: jest.fn(),
      update: jest.fn(),
      findUnique: jest.fn(),
    },
    gmailThread: {
      upsert: jest.fn(),
      update: jest.fn(),
    },
    gmailMessage: {
      upsert: jest.fn(),
      count: jest.fn(),
      findFirst: jest.fn(),
    },
  };

  const reader = {
    listMessages: jest.fn(),
    getRawMessage: jest.fn(),
  };

  const normalizer = {
    normalize: jest.fn(),
  };

  beforeEach(() => {
    jest.resetAllMocks();

    service = new GmailSyncService(
      prisma as unknown as PrismaService,
      reader as unknown as GmailReaderService,
      normalizer as unknown as GmailNormalizerService,
    );

    prisma.gmailAccount.findFirst.mockResolvedValue({
      id: accountId,
    });

    prisma.gmailSyncState.upsert.mockResolvedValue({
      id: 'sync-1',
    });

    prisma.gmailSyncState.updateMany.mockResolvedValue({
      count: 1,
    });

    prisma.gmailSyncState.update.mockResolvedValue({
      id: 'sync-1',
    });

    prisma.gmailThread.upsert.mockResolvedValue({
      id: 'thread-db-1',
    });

    prisma.gmailThread.update.mockResolvedValue({
      id: 'thread-db-1',
    });

    prisma.gmailMessage.upsert.mockResolvedValue({
      id: 'message-db-1',
    });

    prisma.gmailMessage.count
      .mockResolvedValueOnce(1)
      .mockResolvedValueOnce(1);

    prisma.gmailMessage.findFirst.mockResolvedValue({
      subject: 'Teste',
      snippet: 'Mensagem de teste',
      receivedAt: normalizedMessage.receivedAt,
    });

    reader.listMessages.mockResolvedValue({
      messages: [{ id: 'message-1' }],
      nextPageToken: null,
      resultSizeEstimate: 1,
    });

    reader.getRawMessage.mockResolvedValue({
      id: 'message-1',
      threadId: 'gmail-thread-1',
    });

    normalizer.normalize.mockReturnValue({
      ...normalizedMessage,
    });
  });

  it('sincroniza e persiste uma mensagem', async () => {
    const result = await service.sync(
      userId,
      accountId,
      1,
    );

    expect(result.success).toBe(true);
    expect(result.processed).toBe(1);
    expect(result.threadsUpdated).toBe(1);

    expect(prisma.gmailThread.upsert).toHaveBeenCalledTimes(1);
    expect(prisma.gmailMessage.upsert).toHaveBeenCalledTimes(1);

    expect(prisma.gmailSyncState.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'COMPLETED',
          lastSyncMessageCount: 1,
        }),
      }),
    );
  });

  it('impede sincronização de conta não autorizada', async () => {
    prisma.gmailAccount.findFirst.mockResolvedValue(null);

    await expect(
      service.sync(userId, accountId, 1),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(prisma.gmailSyncState.upsert).not.toHaveBeenCalled();
    expect(reader.listMessages).not.toHaveBeenCalled();
  });

  it('impede duas sincronizações simultâneas', async () => {
    prisma.gmailSyncState.updateMany.mockResolvedValue({
      count: 0,
    });

    await expect(
      service.sync(userId, accountId, 1),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(reader.listMessages).not.toHaveBeenCalled();
  });

  it('rejeita limites inválidos', async () => {
    for (const limit of [0, -1, 101, 1.5]) {
      await expect(
        service.sync(userId, accountId, limit),
      ).rejects.toBeInstanceOf(ConflictException);
    }

    expect(prisma.gmailAccount.findFirst).not.toHaveBeenCalled();
  });

  it('registra falha quando Gmail API falha', async () => {
    reader.listMessages.mockRejectedValue(
      new Error('Google API unavailable'),
    );

    await expect(
      service.sync(userId, accountId, 1),
    ).rejects.toBeInstanceOf(BadGatewayException);

    expect(prisma.gmailSyncState.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'FAILED',
          lockExpiresAt: null,
        }),
      }),
    );
  });

  it('registra falha quando persistência falha', async () => {
    prisma.gmailMessage.upsert.mockRejectedValue(
      new Error('Database unavailable'),
    );

    await expect(
      service.sync(userId, accountId, 1),
    ).rejects.toBeInstanceOf(BadGatewayException);

    expect(prisma.gmailSyncState.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          status: 'FAILED',
        }),
      }),
    );
  });

  it('não duplica threads na mesma execução', async () => {
    reader.listMessages.mockResolvedValue({
      messages: [
        { id: 'message-1' },
        { id: 'message-2' },
      ],
      nextPageToken: null,
      resultSizeEstimate: 2,
    });

    const result = await service.sync(
      userId,
      accountId,
      2,
    );

    expect(result.processed).toBe(2);
    expect(result.threadsUpdated).toBe(1);

    expect(prisma.gmailThread.update).toHaveBeenCalledTimes(1);
  });

  it('utiliza paginação para buscar mensagens', async () => {
    reader.listMessages
      .mockResolvedValueOnce({
        messages: [{ id: 'message-1' }],
        nextPageToken: 'next-page',
        resultSizeEstimate: 2,
      })
      .mockResolvedValueOnce({
        messages: [{ id: 'message-2' }],
        nextPageToken: null,
        resultSizeEstimate: 2,
      });

    const result = await service.sync(
      userId,
      accountId,
      2,
    );

    expect(result.processed).toBe(2);

    expect(reader.listMessages).toHaveBeenNthCalledWith(
      2,
      userId,
      accountId,
      1,
      'next-page',
    );
  });

  it('retorna status da sincronização', async () => {
    const expectedStatus = {
      status: 'COMPLETED',
      lastSyncMessageCount: 5,
      totalMessagesSynced: 5,
    };

    prisma.gmailSyncState.findUnique.mockResolvedValue(
      expectedStatus,
    );

    const result = await service.getStatus(
      userId,
      accountId,
    );

    expect(result).toEqual(expectedStatus);

    expect(prisma.gmailSyncState.findUnique).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          gmailAccountId: accountId,
        },
      }),
    );
  });

  it('impede consulta de status de outra conta', async () => {
    prisma.gmailAccount.findFirst.mockResolvedValue(null);

    await expect(
      service.getStatus(userId, accountId),
    ).rejects.toBeInstanceOf(ConflictException);

    expect(prisma.gmailSyncState.findUnique).not.toHaveBeenCalled();
  });

  it('conclui sincronização quando não há mensagens', async () => {
    reader.listMessages.mockResolvedValue({
      messages: [],
      nextPageToken: null,
      resultSizeEstimate: 0,
    });

    const result = await service.sync(
      userId,
      accountId,
      5,
    );

    expect(result.success).toBe(true);
    expect(result.processed).toBe(0);
    expect(result.threadsUpdated).toBe(0);

    expect(prisma.gmailMessage.upsert).not.toHaveBeenCalled();
    expect(prisma.gmailThread.update).not.toHaveBeenCalled();
  });
});
