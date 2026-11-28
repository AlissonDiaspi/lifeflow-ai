import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { createHash } from 'node:crypto';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { GmailReaderService } from '../src/gmail/gmail-reader.service';
process.env.GMAIL_SYNC_WORKER_ENABLED = 'false';
process.env.GMAIL_PROCESSING_WORKER_ENABLED = 'false';
process.env.GMAIL_DIGEST_WORKER_ENABLED = 'false';
async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: false,
  });
  try {
    const prisma = app.get(PrismaService);
    const accounts = await prisma.gmailAccount.findMany({
      where: { isActive: true, user: { isActive: true } },
      select: {
        id: true,
        userId: true,
        tokenExpiresAt: true,
        refreshTokenEncrypted: true,
      },
    });
    if (accounts.length !== 1) {
      console.log(
        JSON.stringify({
          step: 'gmail_preflight',
          status: 'NEEDS_ACCOUNT_SELECTION',
          accounts: accounts.length,
        }),
      );
      return;
    }
    const a = accounts[0];
    try {
      const profile = await app
        .get(GmailReaderService)
        .getMailboxProfile(a.userId, a.id);
      console.log(
        JSON.stringify({
          step: 'gmail_preflight',
          status: 'OK',
          accountRef: createHash('sha256')
            .update(a.id)
            .digest('hex')
            .slice(0, 12),
          mailboxMessages: profile.messagesTotal,
          mailboxThreads: profile.threadsTotal,
          historyCursorPresent: Boolean(profile.historyId),
        }),
      );
    } catch (error: unknown) {
      const e = error as {
        getStatus?: () => number;
        name?: string;
        kind?: string;
        getResponse?: () => unknown;
      };
      console.log(
        JSON.stringify({
          step: 'gmail_preflight',
          status: 'FAILED',
          errorType: e.name,
          statusCode: e.getStatus?.() ?? null,
          kind: e.kind ?? null,
          safeDetail: e.getResponse?.() ?? null,
        }),
      );
      process.exitCode = 1;
    }
  } finally {
    await app.close();
  }
}
void main().catch(() => {
  console.log(
    JSON.stringify({
      step: 'gmail_preflight',
      status: 'APPLICATION_START_FAILED',
    }),
  );
  process.exitCode = 1;
});
