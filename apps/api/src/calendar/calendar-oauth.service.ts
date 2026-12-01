import {
  Injectable,
  BadGatewayException,
  BadRequestException,
  ConflictException,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { createHash, randomBytes } from 'node:crypto';
import { google } from 'googleapis';
import { CodeChallengeMethod, type OAuth2Client } from 'google-auth-library';
import { PrismaService } from '../prisma/prisma.service';
import { GmailCryptoService } from '../gmail/gmail-crypto.service';
import {
  lockOAuthUser,
  oauthEpoch,
  verifyOAuthEpoch,
  invalidateOAuth,
} from '../security/oauth-fence';
export const CALENDAR_SCOPES = [
  'https://www.googleapis.com/auth/calendar.calendarlist.readonly',
  'https://www.googleapis.com/auth/calendar.events',
  'https://www.googleapis.com/auth/userinfo.email',
];
export const stateHash = (value: string) =>
  createHash('sha256').update(value).digest('hex');
@Injectable()
export class CalendarOAuth {
  constructor(
    readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly crypto: GmailCryptoService,
  ) {}
  private client(): OAuth2Client {
    return new google.auth.OAuth2({
      clientId: this.config.getOrThrow<string>('GOOGLE_CLIENT_ID'),
      clientSecret: this.config.getOrThrow<string>('GOOGLE_CLIENT_SECRET'),
      redirectUri:
        this.config.get<string>('CALENDAR_REDIRECT_URI') ??
        this.config.getOrThrow<string>('GOOGLE_REDIRECT_URI'),
      transporterOptions: { timeout: 10000, retry: false },
    });
  }
  async connect(userId: string) {
    if (
      !(await this.prisma.user.findFirst({
        where: { id: userId, isActive: true },
        select: { id: true },
      }))
    )
      throw new UnauthorizedException();
    const state = 'calendar.' + randomBytes(32).toString('base64url'),
      verifier = randomBytes(32).toString('base64url');
    await this.prisma.calendarOAuthState.deleteMany({
      where: { expiresAt: { lt: new Date() } },
    });
    await this.prisma.$transaction(async (tx) => {
      await lockOAuthUser(tx, userId);
      await tx.calendarOAuthState.create({
        data: {
          epoch: await oauthEpoch(tx, userId, 'calendar'),
          stateHash: stateHash(state),
          userId,
          codeVerifierEncrypted: this.crypto.encrypt(verifier),
          expiresAt: new Date(Date.now() + 600000),
        },
      });
    });
    return {
      authorizationUrl: this.client().generateAuthUrl({
        access_type: 'offline',
        prompt: 'consent',
        scope: CALENDAR_SCOPES,
        state,
        code_challenge: createHash('sha256')
          .update(verifier)
          .digest('base64url'),
        code_challenge_method: CodeChallengeMethod.S256,
        include_granted_scopes: false,
      }),
    };
  }
  async callback(state?: string, code?: string, error?: string) {
    if (!state?.startsWith('calendar.'))
      throw new BadRequestException('Invalid Calendar OAuth state');
    const pending = await this.prisma.calendarOAuthState
      .delete({ where: { stateHash: stateHash(state) } })
      .catch((e: unknown) => {
        if (e && typeof e === 'object' && 'code' in e && e.code === 'P2025')
          return null;
        throw e;
      });
    if (!pending || pending.expiresAt < new Date())
      throw new BadRequestException(
        'Calendar authorization expired or already consumed',
      );
    if (error || !code)
      throw new BadRequestException('Calendar authorization was not completed');
    if (
      !(await this.prisma.user.findFirst({
        where: { id: pending.userId, isActive: true },
        select: { id: true },
      }))
    )
      throw new UnauthorizedException();
    const oauth = this.client();
    try {
      const { tokens } = await oauth.getToken({
        code,
        codeVerifier: this.crypto.decrypt(pending.codeVerifierEncrypted),
      });
      if (!tokens.access_token) throw new Error('Missing token');
      oauth.setCredentials(tokens);
      const scopes =
        tokens.scope?.split(' ').filter(Boolean) ??
        (await oauth.getTokenInfo(tokens.access_token)).scopes;
      if (CALENDAR_SCOPES.some((s) => !scopes.includes(s)))
        throw new BadRequestException(
          'Required Calendar permissions were not granted',
        );
      const profile = (
        await google
          .oauth2({ version: 'v2', auth: oauth })
          .userinfo.get({}, { timeout: 10000, retry: false })
      ).data;
      if (!profile.id || !profile.email) throw new Error('Missing identity');
      const existing = await this.prisma.calendarAccount.findUnique({
        where: {
          userId_googleAccountId: {
            userId: pending.userId,
            googleAccountId: profile.id,
          },
        },
      });
      const refresh = tokens.refresh_token
        ? this.crypto.encrypt(tokens.refresh_token)
        : existing?.refreshTokenEncrypted;
      if (!refresh)
        throw new BadGatewayException(
          'Calendar requires an offline refresh token; reconnect with consent',
        );
      const data = {
        email: profile.email,
        accessTokenEncrypted: this.crypto.encrypt(tokens.access_token),
        refreshTokenEncrypted: refresh,
        tokenExpiresAt: tokens.expiry_date
          ? new Date(tokens.expiry_date)
          : null,
        scopes,
        isActive: true,
      };
      const account = await this.prisma.$transaction(async (tx) => {
        await verifyOAuthEpoch(
          tx,
          pending.userId,
          'calendar',
          pending.epoch ?? 0,
        );
        const row = await tx.calendarAccount.upsert({
          where: {
            userId_googleAccountId: {
              userId: pending.userId,
              googleAccountId: profile.id!,
            },
          },
          create: {
            ...data,
            userId: pending.userId,
            googleAccountId: profile.id!,
          },
          update: { ...data, authVersion: { increment: 1 } },
        });
        await tx.calendarCollection.updateMany({
          where: { accountId: row.id },
          data: {
            syncToken: null,
            pageToken: null,
            generation: null,
            syncStatus: 'NOT_STARTED',
            syncRequested: false,
            leaseOwner: null,
            leaseUntil: null,
            lastError: null,
          },
        });
        return row;
      });
      return {
        connected: true,
        accountId: account.id,
        email: account.email,
        calendarAuthorization: true,
      };
    } catch (e) {
      if (e instanceof BadRequestException || e instanceof BadGatewayException)
        throw e;
      throw new BadGatewayException(
        'Calendar OAuth exchange or identity lookup failed',
      );
    }
  }
  accounts(userId: string) {
    return this.prisma.calendarAccount.findMany({
      where: { userId, isActive: true },
      select: {
        id: true,
        email: true,
        scopes: true,
        createdAt: true,
        authVersion: true,
      },
      orderBy: { createdAt: 'asc' },
    });
  }
  async authorized(userId: string, accountId: string) {
    const account = await this.prisma.calendarAccount.findFirst({
      where: {
        id: accountId,
        userId,
        isActive: true,
        user: { isActive: true },
      },
    });
    if (!account) throw new NotFoundException('Calendar account not found');
    if (CALENDAR_SCOPES.some((scope) => !account.scopes.includes(scope)))
      throw new ConflictException(
        'Reconnect Calendar with the required scopes',
      );
    const oauth = this.client();
    oauth.setCredentials({
      access_token: this.crypto.decrypt(account.accessTokenEncrypted),
      refresh_token: this.crypto.decrypt(account.refreshTokenEncrypted),
      expiry_date: account.tokenExpiresAt?.getTime(),
    });
    if (
      !account.tokenExpiresAt ||
      account.tokenExpiresAt.getTime() < Date.now() + 60000
    ) {
      try {
        const tokens = (await oauth.refreshAccessToken()).credentials;
        if (!tokens.access_token) throw new Error('Missing token');
        const saved = await this.prisma.calendarAccount.updateMany({
          where: {
            id: accountId,
            isActive: true,
            authVersion: account.authVersion,
          },
          data: {
            accessTokenEncrypted: this.crypto.encrypt(tokens.access_token),
            tokenExpiresAt: tokens.expiry_date
              ? new Date(tokens.expiry_date)
              : null,
            ...(tokens.refresh_token
              ? {
                  refreshTokenEncrypted: this.crypto.encrypt(
                    tokens.refresh_token,
                  ),
                }
              : {}),
          },
        });
        if (!saved.count) throw new Error('Authorization changed');
        oauth.setCredentials({ ...oauth.credentials, ...tokens });
      } catch {
        throw new ConflictException(
          'Calendar authorization could not be renewed; reconnect Calendar',
        );
      }
    }
    return oauth;
  }
  async disconnect(userId: string, id: string) {
    const account = await this.prisma.$transaction(async (tx) => {
      await lockOAuthUser(tx, userId);
      await tx.$queryRaw`SELECT id FROM "CalendarAccount" WHERE id=${id} AND "userId"=${userId} FOR UPDATE`;
      const owned = await tx.calendarAccount.findFirst({
        where: { id, userId },
      });
      if (!owned) throw new NotFoundException('Calendar account not found');
      if (
        await tx.calendarMutation.count({
          where: {
            calendar: { accountId: id },
            OR: [
              { status: { in: ['SENDING', 'UNKNOWN'] } },
              {
                status: 'PENDING',
                approval: {
                  status: { in: ['PENDING', 'PROCESSING', 'FAILED'] },
                },
              },
            ],
          },
        })
      )
        throw new ConflictException(
          'Reject pending approvals and reconcile in-flight or uncertain Calendar writes before disconnecting',
        );
      await invalidateOAuth(tx, userId, 'calendar');
      await tx.calendarAccount.delete({ where: { id } });
      const shared = await tx.gmailAccount.findFirst({
        where: {
          userId,
          googleAccountId: owned.googleAccountId,
          isActive: true,
        },
        select: { id: true },
      });
      return { ...owned, shared: !!shared };
    });
    const revocation = account.shared
      ? 'not_requested_shared_google_grant'
      : (await this.revokeGrant(account.refreshTokenEncrypted))
        ? 'completed'
        : 'not_confirmed';
    return {
      disconnected: true,
      googleRevocation: revocation,
      externalEventsDeleted: false,
    };
  }
  async revokeGrant(encrypted: string) {
    try {
      await this.client().revokeToken(this.crypto.decrypt(encrypted));
      return true;
    } catch {
      return false;
    }
  }
}
