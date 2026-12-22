import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import type { OAuth2Client } from 'google-auth-library';
import { google } from 'googleapis';

import { GmailService } from './gmail.service';
import { GmailCryptoService } from './gmail-crypto.service';
import { PrismaService } from '../prisma/prisma.service';

describe('GmailService — OAuth 2.0', () => {
  let service: GmailService;

  const userId = 'user-1';
  const accountId = 'gmail-1';

  const prisma = {
    $transaction: jest.fn(),
    $queryRaw: jest.fn(),
    integrationFence: { findUnique: jest.fn(), upsert: jest.fn() },
    gmailReplyDraft: { count: jest.fn() },
    calendarAccount: { findFirst: jest.fn() },
    gmailOAuthState: {
      deleteMany: jest.fn(),
      create: jest.fn(),
      delete: jest.fn(),
    },
    gmailAccount: {
      findFirst: jest.fn(),
      findUnique: jest.fn(),
      findMany: jest.fn(),
      upsert: jest.fn(),
      update: jest.fn(),
      delete: jest.fn(),
    },
    user: {
      findUnique: jest.fn(),
    },
  };

  const config = {
    getOrThrow: jest.fn((key: string) => {
      const values: Record<string, string> = {
        GOOGLE_CLIENT_ID: 'test-client-id',
        GOOGLE_CLIENT_SECRET: 'test-client-secret',
        GOOGLE_REDIRECT_URI:
          'http://localhost:3001/api/integrations/gmail/callback',
      };

      return values[key];
    }),
  };

  const crypto = {
    encrypt: jest.fn((value: string) => `encrypted:${value}`),
    decrypt: jest.fn((value: string) => value.replace(/^encrypted:/, '')),
  };

  const oauth = {
    credentials: {},
    generateAuthUrl: jest.fn(),
    getToken: jest.fn(),
    setCredentials: jest.fn(),
    refreshAccessToken: jest.fn(),
    revokeToken: jest.fn(),
  };

  const pendingState = {
    id: 'state-1',
    stateHash: 'hashed-state',
    userId,
    codeVerifierEncrypted: 'encrypted:verifier',
    expiresAt: new Date(Date.now() + 600_000),
  };

  const account = {
    id: accountId,
    userId,
    email: 'teste@gmail.com',
    googleAccountId: 'google-1',
    accessTokenEncrypted: 'encrypted:access-token',
    refreshTokenEncrypted: 'encrypted:refresh-token',
    tokenExpiresAt: new Date(Date.now() + 3_600_000),
    scopes: [],
    isActive: true,
  };

  beforeEach(() => {
    prisma.integrationFence.findUnique.mockResolvedValue(null);
    prisma.$transaction.mockImplementation((work: (tx: unknown) => unknown) =>
      work(prisma),
    );
    prisma.gmailReplyDraft.count.mockResolvedValue(0);
    prisma.calendarAccount.findFirst.mockResolvedValue(null);
    jest.clearAllMocks();

    service = new GmailService(
      prisma as unknown as PrismaService,
      config as never,
      crypto as unknown as GmailCryptoService,
    );

    jest
      .spyOn(
        service as unknown as {
          oauthClient: () => OAuth2Client;
        },
        'oauthClient',
      )
      .mockReturnValue(oauth as unknown as OAuth2Client);

    prisma.gmailOAuthState.delete.mockResolvedValue(pendingState);

    prisma.gmailAccount.findFirst.mockResolvedValue(account);
    prisma.gmailAccount.findUnique.mockResolvedValue(null);
    prisma.gmailAccount.findMany.mockResolvedValue([]);
    prisma.gmailAccount.update.mockResolvedValue(account);
    prisma.gmailAccount.delete.mockResolvedValue(account);

    prisma.user.findUnique.mockResolvedValue({
      id: userId,
      isActive: true,
    });

    oauth.getToken.mockResolvedValue({
      tokens: {
        access_token: 'new-access-token',
        refresh_token: 'new-refresh-token',
      },
    });

    oauth.refreshAccessToken.mockResolvedValue({
      credentials: {
        access_token: 'refreshed-access-token',
        expiry_date: Date.now() + 3_600_000,
      },
    });

    oauth.revokeToken.mockResolvedValue({});
  });

  describe('Validação do OAuth state', () => {
    it('rejeita state ausente', async () => {
      await expect(service.callback(undefined, 'code')).rejects.toBeInstanceOf(
        BadRequestException,
      );

      expect(prisma.gmailOAuthState.delete).not.toHaveBeenCalled();
    });

    it('rejeita state inexistente', async () => {
      prisma.gmailOAuthState.delete.mockRejectedValue({
        code: 'P2025',
      });

      await expect(
        service.callback('invalid-state', 'code'),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(oauth.getToken).not.toHaveBeenCalled();
    });

    it('rejeita state expirado', async () => {
      prisma.gmailOAuthState.delete.mockResolvedValue({
        ...pendingState,
        expiresAt: new Date(Date.now() - 60_000),
      });

      await expect(
        service.callback('expired-state', 'code'),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(oauth.getToken).not.toHaveBeenCalled();
    });

    it('rejeita state reutilizado', async () => {
      prisma.gmailOAuthState.delete
        .mockResolvedValueOnce(pendingState)
        .mockRejectedValueOnce({ code: 'P2025' });

      await expect(
        service.callback('same-state', undefined, 'access_denied'),
      ).rejects.toBeInstanceOf(BadRequestException);

      await expect(
        service.callback('same-state', 'code'),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(prisma.gmailOAuthState.delete).toHaveBeenCalledTimes(2);
      expect(oauth.getToken).not.toHaveBeenCalled();
    });

    it('propaga erros inesperados do banco', async () => {
      prisma.gmailOAuthState.delete.mockRejectedValue(
        new Error('Database unavailable'),
      );

      await expect(service.callback('valid-state', 'code')).rejects.toThrow(
        'Database unavailable',
      );
    });

    it('rejeita autorização de usuário inativo', async () => {
      prisma.user.findUnique.mockResolvedValue({
        id: userId,
        isActive: false,
      });

      await expect(
        service.callback('valid-state', 'code'),
      ).rejects.toBeInstanceOf(UnauthorizedException);

      expect(oauth.getToken).not.toHaveBeenCalled();
    });

    it('rejeita callback sem código de autorização', async () => {
      await expect(
        service.callback('valid-state', undefined),
      ).rejects.toBeInstanceOf(BadRequestException);

      expect(oauth.getToken).not.toHaveBeenCalled();
    });

    it('trata falha na troca do código com o Google', async () => {
      oauth.getToken.mockRejectedValue(new Error('Google unavailable'));

      await expect(
        service.callback('valid-state', 'code'),
      ).rejects.toBeInstanceOf(BadGatewayException);
    });
  });

  describe('Isolamento entre usuários', () => {
    it('não permite acessar conta de outro usuário', async () => {
      prisma.gmailAccount.findFirst.mockResolvedValue(null);

      await expect(
        service.getAuthorizedClient('outro-user', accountId),
      ).rejects.toBeInstanceOf(NotFoundException);

      expect(prisma.gmailAccount.findFirst).toHaveBeenCalledWith({
        where: {
          id: accountId,
          userId: 'outro-user',
          isActive: true,
        },
      });
    });

    it('não permite desconectar conta de outro usuário', async () => {
      prisma.gmailAccount.findFirst.mockResolvedValue(null);

      await expect(
        service.disconnect('outro-user', accountId),
      ).rejects.toBeInstanceOf(NotFoundException);

      expect(prisma.gmailAccount.delete).not.toHaveBeenCalled();
    });

    it('lista apenas contas do usuário autenticado', async () => {
      await service.listAccounts(userId);

      expect(prisma.gmailAccount.findMany).toHaveBeenCalledWith(
        expect.objectContaining({
          where: {
            userId,
            isActive: true,
          },
        }),
      );
    });
  });

  describe('Renovação automática de tokens', () => {
    it('não renova token ainda válido', async () => {
      await service.getAuthorizedClient(userId, accountId);

      expect(oauth.refreshAccessToken).not.toHaveBeenCalled();
      expect(prisma.gmailAccount.update).not.toHaveBeenCalled();
    });

    it('renova token expirado e persiste o novo token', async () => {
      prisma.gmailAccount.findFirst.mockResolvedValue({
        ...account,
        tokenExpiresAt: new Date(Date.now() - 60_000),
      });

      await service.getAuthorizedClient(userId, accountId);

      expect(oauth.refreshAccessToken).toHaveBeenCalledTimes(1);

      const call = prisma.gmailAccount.update.mock.calls.at(-1) as
        | [{ where: { id: string }; data: { accessTokenEncrypted: string } }]
        | undefined;
      expect(call?.[0].where.id).toBe(accountId);
      expect(call?.[0].data.accessTokenEncrypted).toBe(
        'encrypted:refreshed-access-token',
      );
    });

    it('retorna erro controlado quando Google falha', async () => {
      prisma.gmailAccount.findFirst.mockResolvedValue({
        ...account,
        tokenExpiresAt: new Date(Date.now() - 60_000),
      });

      oauth.refreshAccessToken.mockRejectedValue(
        new Error('Google unavailable'),
      );

      await expect(
        service.getAuthorizedClient(userId, accountId),
      ).rejects.toBeInstanceOf(BadGatewayException);
    });

    it('indica reconexão quando o Google recusa a autorização', async () => {
      prisma.gmailAccount.findFirst.mockResolvedValue({
        ...account,
        tokenExpiresAt: new Date(0),
      });
      oauth.refreshAccessToken.mockRejectedValueOnce({
        response: { data: { error: 'invalid_grant' } },
      });
      await expect(
        service.getAuthorizedClient(userId, accountId),
      ).rejects.toMatchObject({ response: { code: 'GMAIL_RECONNECT_REQUIRED' } });
    });

    it('exige reconexão sem refresh token', async () => {
      prisma.gmailAccount.findFirst.mockResolvedValue({
        ...account,
        refreshTokenEncrypted: null,
      });

      await expect(
        service.getAuthorizedClient(userId, accountId),
      ).rejects.toBeInstanceOf(ConflictException);

      expect(oauth.refreshAccessToken).not.toHaveBeenCalled();
    });
  });

  describe('Desconexão', () => {
    it('rejeita callback consumido antes de uma desconexão concorrente', async () => {
      let entered!: () => void,
        release!: (value: {
          tokens: {
            access_token: string;
            refresh_token: string;
            scope: string;
          };
        }) => void;
      const started = new Promise<void>((resolve) => {
        entered = resolve;
      });
      oauth.getToken.mockImplementation(() => {
        entered();
        return new Promise((resolve) => {
          release = resolve;
        });
      });
      const profile = jest.spyOn(google, 'oauth2').mockReturnValue({
        userinfo: {
          get: jest.fn().mockResolvedValue({
            data: { id: 'google-fixture', email: 'fixture@example.test' },
          }),
        },
      } as unknown as ReturnType<typeof google.oauth2>);
      const attempt = expect(
        service.callback('valid-state', 'code'),
      ).rejects.toBeInstanceOf(BadRequestException);
      await started;
      prisma.integrationFence.findUnique.mockResolvedValue({ epoch: 1 });
      release({
        tokens: {
          access_token: 'late-access',
          refresh_token: 'late-refresh',
          scope:
            'https://www.googleapis.com/auth/gmail.readonly https://www.googleapis.com/auth/gmail.send https://www.googleapis.com/auth/userinfo.email',
        },
      });
      try {
        await attempt;
      } finally {
        profile.mockRestore();
      }
      expect(prisma.integrationFence.findUnique).toHaveBeenCalled();
      expect(prisma.gmailAccount.upsert).not.toHaveBeenCalled();
    });
    it('preserva a autorização Calendar compartilhada e bloqueia perda de recibo de envio incerto', async () => {
      prisma.gmailReplyDraft.count.mockResolvedValueOnce(1);
      await expect(
        service.disconnect(userId, accountId),
      ).rejects.toBeInstanceOf(ConflictException);
      expect(prisma.gmailAccount.delete).not.toHaveBeenCalled();
      prisma.calendarAccount.findFirst.mockResolvedValueOnce({
        id: 'shared-calendar',
      });
      expect(
        (await service.disconnect(userId, accountId)).googleRevocation,
      ).toBe('not_requested_shared_google_grant');
      expect(oauth.revokeToken).not.toHaveBeenCalled();
    });
    it('remove a conexão e revoga o token', async () => {
      const result = await service.disconnect(userId, accountId);

      expect(result).toEqual({
        disconnected: true,
        googleRevocation: 'completed',
      });

      expect(prisma.gmailAccount.delete).toHaveBeenCalledWith({
        where: { id: accountId },
      });

      expect(oauth.revokeToken).toHaveBeenCalledWith('refresh-token');
    });

    it('informa quando a revogação remota falha', async () => {
      oauth.revokeToken.mockRejectedValue(new Error('Google unavailable'));

      const result = await service.disconnect(userId, accountId);

      expect(result).toEqual({
        disconnected: true,
        googleRevocation: 'not_confirmed',
      });
    });
  });
});
