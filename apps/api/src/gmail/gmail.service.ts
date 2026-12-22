import {
  BadGatewayException,
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes } from 'node:crypto';
import { google } from 'googleapis';
import {
  CodeChallengeMethod,
  type Credentials,
  type OAuth2Client,
} from 'google-auth-library';

import { PrismaService } from '../prisma/prisma.service';
import { GmailCryptoService } from './gmail-crypto.service';
import {
  lockOAuthUser,
  oauthEpoch,
  verifyOAuthEpoch,
  invalidateOAuth,
} from '../security/oauth-fence';

const OAUTH_TTL_MS = 10 * 60 * 1000;

const SCOPES = [
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
  'https://www.googleapis.com/auth/userinfo.email',
];

@Injectable()
export class GmailService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly crypto: GmailCryptoService,
  ) {}

  private oauthClient(): OAuth2Client {
    return new google.auth.OAuth2({
      clientId: this.config.getOrThrow<string>('GOOGLE_CLIENT_ID'),
      clientSecret: this.config.getOrThrow<string>('GOOGLE_CLIENT_SECRET'),
      redirectUri: this.config.getOrThrow<string>('GOOGLE_REDIRECT_URI'),
      transporterOptions: { timeout: 15_000, retry: false },
    });
  }

  private hash(value: string): string {
    return createHash('sha256').update(value).digest('hex');
  }

  async connect(userId: string) {
    const state = randomBytes(32).toString('base64url');
    const verifier = randomBytes(32).toString('base64url');

    const challenge = createHash('sha256').update(verifier).digest('base64url');

    await this.prisma.$transaction(async (tx) => {
      await lockOAuthUser(tx, userId);
      await tx.gmailOAuthState.create({
        data: {
          epoch: await oauthEpoch(tx, userId, 'gmail'),
          stateHash: this.hash(state),
          userId,
          codeVerifierEncrypted: this.crypto.encrypt(verifier),
          expiresAt: new Date(Date.now() + OAUTH_TTL_MS),
        },
      });
    });

    const url = this.oauthClient().generateAuthUrl({
      access_type: 'offline',
      prompt: 'consent',
      scope: SCOPES,
      state,
      code_challenge: challenge,
      code_challenge_method: CodeChallengeMethod.S256,
      include_granted_scopes: true,
    });

    return {
      authorizationUrl: url,
    };
  }

  async callback(
    state: string | undefined,
    code: string | undefined,
    error?: string,
  ) {
    if (!state) {
      throw new BadRequestException('Missing OAuth state');
    }

    const stateHash = this.hash(state);

    // Consome o state de forma atômica.
    // Apenas uma requisição pode excluir o registro.
    // P2025 significa que o registro não existe mais.
    const pending = await this.prisma.gmailOAuthState
      .delete({
        where: { stateHash },
      })
      .catch((err: unknown) => {
        if (
          typeof err === 'object' &&
          err !== null &&
          'code' in err &&
          err.code === 'P2025'
        ) {
          return null;
        }

        throw err;
      });

    if (!pending || pending.expiresAt <= new Date()) {
      throw new BadRequestException('Invalid or expired OAuth state');
    }

    if (error) {
      throw new BadRequestException('Google authorization was not completed');
    }

    if (!code) {
      throw new BadRequestException('Missing authorization code');
    }

    const user = await this.prisma.user.findUnique({
      where: {
        id: pending.userId,
      },
      select: {
        id: true,
        isActive: true,
      },
    });

    if (!user?.isActive) {
      throw new UnauthorizedException('User is not active');
    }

    const verifier = this.crypto.decrypt(pending.codeVerifierEncrypted);

    const oauth = this.oauthClient();

    let tokens: Credentials;

    try {
      const result = await oauth.getToken({
        code,
        codeVerifier: verifier,
        redirect_uri: this.config.getOrThrow<string>('GOOGLE_REDIRECT_URI'),
      });

      tokens = result.tokens;
    } catch {
      throw new BadGatewayException(
        'Google authorization code exchange failed',
      );
    }

    if (!tokens.access_token) {
      throw new BadGatewayException('Google did not return an access token');
    }

    oauth.setCredentials(tokens);

    let googleAccountId: string;
    let email: string;

    try {
      const profile = await google
        .oauth2({
          version: 'v2',
          auth: oauth,
        })
        .userinfo.get();

      if (!profile.data.id || !profile.data.email) {
        throw new Error('Missing Google account identity');
      }

      googleAccountId = profile.data.id;
      email = profile.data.email;
    } catch {
      throw new BadGatewayException('Unable to identify Google account');
    }

    const existing = await this.prisma.gmailAccount.findUnique({
      where: {
        userId_googleAccountId: {
          userId: pending.userId,
          googleAccountId,
        },
      },
    });

    if (!tokens.refresh_token && !existing?.refreshTokenEncrypted) {
      throw new BadGatewayException('Google did not provide a refresh token');
    }

    const grantedScopes =
      tokens.scope?.split(' ').filter(Boolean) ?? existing?.scopes ?? [];

    for (const scope of SCOPES) {
      if (!grantedScopes.includes(scope)) {
        throw new BadRequestException(
          'Required Gmail permissions were not granted',
        );
      }
    }

    const data = {
      email,
      accessTokenEncrypted: this.crypto.encrypt(tokens.access_token),
      tokenExpiresAt: tokens.expiry_date ? new Date(tokens.expiry_date) : null,
      scopes: grantedScopes,
      isActive: true,
    };

    const account = await this.prisma.$transaction(async (tx) => {
      await verifyOAuthEpoch(tx, pending.userId, 'gmail', pending.epoch ?? 0);
      return tx.gmailAccount.upsert({
        where: {
          userId_googleAccountId: {
            userId: pending.userId,
            googleAccountId,
          },
        },
        create: {
          ...data,
          userId: pending.userId,
          googleAccountId,
          refreshTokenEncrypted: tokens.refresh_token
            ? this.crypto.encrypt(tokens.refresh_token)
            : null,
        },
        update: {
          ...data,
          ...(tokens.refresh_token
            ? {
                refreshTokenEncrypted: this.crypto.encrypt(
                  tokens.refresh_token,
                ),
              }
            : {}),
        },
      });
    });

    return {
      connected: true,
      accountId: account.id,
      email: account.email,
    };
  }

  async listAccounts(userId: string) {
    return this.prisma.gmailAccount.findMany({
      where: {
        userId,
        isActive: true,
      },
      select: {
        id: true,
        email: true,
        scopes: true,
        createdAt: true,
        updatedAt: true,
      },
      orderBy: {
        createdAt: 'desc',
      },
    });
  }

  async getAuthorizedClient(
    userId: string,
    accountId: string,
  ): Promise<OAuth2Client> {
    const account = await this.prisma.gmailAccount.findFirst({
      where: {
        id: accountId,
        userId,
        isActive: true,
      },
    });

    if (!account) {
      throw new NotFoundException('Gmail account not found');
    }

    if (!account.refreshTokenEncrypted) {
      throw new ConflictException({ code: 'GMAIL_RECONNECT_REQUIRED' });
    }

    const oauth = this.oauthClient();

    oauth.setCredentials({
      access_token: this.crypto.decrypt(account.accessTokenEncrypted),
      refresh_token: this.crypto.decrypt(account.refreshTokenEncrypted),
      expiry_date: account.tokenExpiresAt?.getTime(),
    });

    const expiry = account.tokenExpiresAt?.getTime() ?? 0;

    if (expiry <= Date.now() + 60_000) {
      try {
        const result = await oauth.refreshAccessToken();
        const refreshed = result.credentials;

        if (!refreshed.access_token) {
          throw new Error('Missing refreshed access token');
        }

        await this.prisma.gmailAccount.update({
          where: {
            id: account.id,
          },
          data: {
            accessTokenEncrypted: this.crypto.encrypt(refreshed.access_token),
            tokenExpiresAt: refreshed.expiry_date
              ? new Date(refreshed.expiry_date)
              : null,
            ...(refreshed.refresh_token
              ? {
                  refreshTokenEncrypted: this.crypto.encrypt(
                    refreshed.refresh_token,
                  ),
                }
              : {}),
          },
        });

        oauth.setCredentials({
          ...oauth.credentials,
          ...refreshed,
        });
      } catch (error) {
        const response = (error as { response?: { data?: { error?: string } } })
          ?.response;
        if (response?.data?.error === 'invalid_grant') {
          throw new ConflictException({ code: 'GMAIL_RECONNECT_REQUIRED' });
        }
        throw new BadGatewayException('Unable to refresh Gmail authorization');
      }
    }

    return oauth;
  }

  async disconnect(userId: string, accountId: string) {
    const account = await this.prisma.$transaction(async (tx) => {
      await lockOAuthUser(tx, userId);
      await tx.$queryRaw`SELECT id FROM "GmailAccount" WHERE id=${accountId} AND "userId"=${userId} FOR UPDATE`;
      const owned = await tx.gmailAccount.findFirst({
        where: {
          id: accountId,
          userId,
          isActive: true,
        },
      });
      if (!owned) {
        throw new NotFoundException('Gmail account not found');
      }
      if (
        await tx.gmailReplyDraft.count({
          where: {
            gmailAccountId: accountId,
            status: { in: ['SENDING', 'UNKNOWN'] },
          },
        })
      )
        throw new ConflictException(
          'Reconcile in-flight or uncertain sends before disconnecting Gmail',
        );
      const shared = await tx.calendarAccount.findFirst({
        where: {
          userId,
          googleAccountId: owned.googleAccountId,
          isActive: true,
        },
        select: { id: true },
      });
      await invalidateOAuth(tx, userId, 'gmail');
      await tx.gmailAccount.delete({
        where: {
          id: owned.id,
        },
      });
      return { ...owned, shared: !!shared };
    });
    if (account.shared)
      return {
        disconnected: true,
        googleRevocation: 'not_requested_shared_google_grant',
      };

    try {
      const token = account.refreshTokenEncrypted
        ? this.crypto.decrypt(account.refreshTokenEncrypted)
        : this.crypto.decrypt(account.accessTokenEncrypted);

      await this.oauthClient().revokeToken(token);

      return {
        disconnected: true,
        googleRevocation: 'completed',
      };
    } catch {
      return {
        disconnected: true,
        googleRevocation: 'not_confirmed',
      };
    }
  }
}
