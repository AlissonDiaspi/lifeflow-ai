
import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import type { OAuth2Client } from 'google-auth-library';

import { GmailService } from './gmail.service';
import { GmailCryptoService } from './gmail-crypto.service';
import { PrismaService } from '../prisma/prisma.service';

describe('GmailService — OAuth 2.0', () => {
  let service: GmailService;

  const userId = 'user-1';
  const accountId = 'gmail-1';

  const prisma = {
    gmailOAuthState: {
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
    decrypt: jest.fn((value: string) =>
      value.replace(/^encrypted:/, ''),
    ),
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
      await expect(
        service.callback(undefined, 'code'),
      ).rejects.toBeInstanceOf(BadRequestException);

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
        service.callback(
          'same-state',
          undefined,
          'access_denied',
        ),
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

      await expect(
        service.callback('valid-state', 'code'),
      ).rejects.toThrow('Database unavailable');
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
      oauth.getToken.mockRejectedValue(
        new Error('Google unavailable'),
      );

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

      expect(prisma.gmailAccount.update).toHaveBeenCalledWith({
        where: {
          id: accountId,
        },
        data: expect.objectContaining({
          accessTokenEncrypted:
            'encrypted:refreshed-access-token',
        }),
      });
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
    it('remove a conexão e revoga o token', async () => {
      const result = await service.disconnect(userId, accountId);

      expect(result).toEqual({
        disconnected: true,
        googleRevocation: 'completed',
      });

      expect(prisma.gmailAccount.delete).toHaveBeenCalledWith({
        where: { id: accountId },
      });

      expect(oauth.revokeToken).toHaveBeenCalledWith(
        'refresh-token',
      );
    });

    it('informa quando a revogação remota falha', async () => {
      oauth.revokeToken.mockRejectedValue(
        new Error('Google unavailable'),
      );

      const result = await service.disconnect(userId, accountId);

      expect(result).toEqual({
        disconnected: true,
        googleRevocation: 'not_confirmed',
      });
    });
  });
});
