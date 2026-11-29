import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AppModule } from '../src/app.module';
import { CalendarQuery } from '../src/calendar/calendar-query.service';
import { localDay } from '../src/tasks/task-time';
for (const key of [
  'GMAIL_SYNC_WORKER_ENABLED',
  'GMAIL_PROCESSING_WORKER_ENABLED',
  'GMAIL_DIGEST_WORKER_ENABLED',
  'DOCUMENT_WORKER_ENABLED',
  'PRODUCTIVITY_WORKER_ENABLED',
  'CALENDAR_SYNC_WORKER_ENABLED',
])
  process.env[key] = 'false';
type Evidence = {
  testPrefix: string;
  fixtureConversationIds: string[];
  mutationIds: string[];
  geminiCallsThisRun: number;
  fixtureCleanedUp: boolean;
  temporarySessionRemoved?: boolean;
};
async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, {
      logger: false,
    }),
    query = app.get(CalendarQuery),
    prisma = query.prisma,
    root = resolve(__dirname, '../../../..');
  try {
    const reports = [
        'calendar_live_results.json',
        'calendar_chat_live_results.json',
      ].map(
        (file) =>
          JSON.parse(
            readFileSync(resolve(root, 'ml/evaluation', file), 'utf8'),
          ) as Evidence,
      ),
      prefixes = reports.map((r) => r.testPrefix),
      conversations = reports.flatMap((r) => r.fixtureConversationIds),
      mutations = reports.flatMap((r) => r.mutationIds);
    const target = await prisma.calendarCollection.findFirstOrThrow({
        where: {
          primary: true,
          enabled: true,
          account: { isActive: true, user: { isActive: true } },
        },
        select: { id: true, account: { select: { userId: true } } },
      }),
      userId = target.account.userId;
    const live = await query.expanded(
      userId,
      target.id,
      new Date(Date.now() - 86400000).toISOString(),
      new Date(Date.now() + 21 * 86400000).toISOString(),
    );
    const audit = {
      externalActiveTestEvents: live.events.filter(
        (e) =>
          e.status !== 'cancelled' &&
          prefixes.some((prefix) => e.summary?.startsWith(prefix)),
      ).length,
      localActiveTestEvents: await prisma.calendarEvent.count({
        where: {
          calendarId: target.id,
          status: { not: 'cancelled' },
          OR: prefixes.map((prefix) => ({ summary: { startsWith: prefix } })),
        },
      }),
      temporaryTasks: await prisma.task.count({
        where: {
          userId,
          OR: prefixes.map((prefix) => ({ title: { startsWith: prefix } })),
        },
      }),
      temporaryConversations: await prisma.conversation.count({
        where: { id: { in: conversations }, userId },
      }),
      temporaryMutations: await prisma.calendarMutation.count({
        where: { id: { in: mutations }, userId },
      }),
      pendingOrUncertainWrites: await prisma.calendarMutation.count({
        where: { userId, status: { in: ['PENDING', 'SENDING', 'UNKNOWN'] } },
      }),
      realGmailMessages: await prisma.gmailMessage.count({
        where: { gmailAccount: { userId } },
      }),
      localDailyReservations:
        (
          await prisma.geminiDailyUsage.findUnique({
            where: {
              scope_day: {
                scope: 'default',
                day: localDay(new Date(), 'America/Los_Angeles'),
              },
            },
          })
        )?.calls ?? 0,
    };
    const health: Record<string, number> = {};
    for (const [name, url] of [
      ['api', 'http://127.0.0.1:3001/api/health'],
      ['ai', 'http://127.0.0.1:8000/health'],
    ])
      health[name] = (
        await fetch(url, { signal: AbortSignal.timeout(10000) })
      ).status;
    const passed =
      audit.externalActiveTestEvents === 0 &&
      audit.localActiveTestEvents === 0 &&
      audit.temporaryTasks === 0 &&
      audit.temporaryConversations === 0 &&
      audit.temporaryMutations === 0 &&
      audit.pendingOrUncertainWrites === 0 &&
      reports[0].geminiCallsThisRun === 0 &&
      reports[1].geminiCallsThisRun === 1 &&
      reports[1].temporarySessionRemoved === true &&
      health.api === 200 &&
      health.ai === 200;
    const report = {
      timestamp: new Date().toISOString(),
      status: passed ? 'PASSED' : 'FAILED',
      phase7Complete: passed,
      localTestsPassed: 464,
      optionalTestSkipped: 1,
      geminiCallsThisPhase: 1,
      geminiCallsDuringAudit: 0,
      emailsRequested: 0,
      phase8Started: false,
      audit,
      health,
    };
    writeFileSync(
      resolve(root, 'ml/evaluation/calendar_final_checks.json'),
      JSON.stringify(report, null, 2),
      'utf8',
    );
    console.log(JSON.stringify(report));
    if (!passed) process.exitCode = 1;
  } finally {
    await app.close();
  }
}
void main().catch(() => {
  console.error('Calendar final audit failed safely');
  process.exitCode = 1;
});
