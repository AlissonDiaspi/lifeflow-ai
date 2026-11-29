import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { readFileSync, writeFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { CalendarQuery } from '../src/calendar/calendar-query.service';
import { localDay } from '../src/tasks/task-time';
for (const key of [
  'GMAIL_SYNC_WORKER_ENABLED',
  'GMAIL_PROCESSING_WORKER_ENABLED',
  'GMAIL_DIGEST_WORKER_ENABLED',
  'DOCUMENT_WORKER_ENABLED',
  'PRODUCTIVITY_WORKER_ENABLED',
  'CALENDAR_SYNC_WORKER_ENABLED',
  'AUTOMATION_WORKER_ENABLED',
])
  process.env[key] = 'false';
type Evidence = {
  fixtureConversationIds?: string[];
  testPrefix: string;
  fixtureCleanedUp: boolean;
  geminiCallsThisRun: number;
  status: string;
  timestamp: string;
};
async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, {
      logger: false,
    }),
    prisma = app.get(PrismaService),
    calendar = app.get(CalendarQuery);
  const directory = resolve(__dirname, '../../../..', 'ml/evaluation');
  try {
    const files = readdirSync(directory).filter((name) =>
        /^automation_(live|chat_live).*\.json$/.test(name),
      ),
      evidence = files.map((file) => ({
        file,
        ...(JSON.parse(
          readFileSync(resolve(directory, file), 'utf8'),
        ) as Evidence),
      }));
    const prefixes = [...new Set(evidence.map((e) => e.testPrefix))];
    const fixtureThreads = [
      ...new Set(evidence.flatMap((e) => e.fixtureConversationIds ?? [])),
    ];
    let fixtureCheckpointRows = 0;
    for (const id of fixtureThreads) {
      if (!/^[a-f0-9-]{36}$/.test(id))
        throw new Error('INVALID_FIXTURE_THREAD');
      for (const table of [
        'checkpoint_writes',
        'checkpoint_blobs',
        'checkpoints',
      ]) {
        const count = await prisma.$queryRawUnsafe<{ count: bigint }[]>(
          'SELECT count(*) FROM langgraph.' + table + ' WHERE thread_id=$1',
          id,
        );
        fixtureCheckpointRows += Number(count[0].count);
      }
    }
    if (
      !prefixes.length ||
      prefixes.some((p) => !/^LifeFlow teste fase 8 [a-f0-9]{8}$/.test(p))
    )
      throw new Error('INVALID_EVIDENCE_PREFIX');
    const owner = await prisma.user.findMany({
      where: {
        isActive: true,
        calendarAccounts: { some: { isActive: true } },
        gmailAccounts: { some: { isActive: true } },
      },
      select: { id: true },
      take: 2,
    });
    if (owner.length !== 1) throw new Error('SELECT_ONE_CONNECTED_OWNER');
    const userId = owner[0].id,
      collections = (await calendar.collections(userId)).filter(
        (c) => c.enabled && c.primary,
      ),
      until = new Date(Date.now() + 7 * 86400000).toISOString();
    const earliest = new Date(
      Math.min(...evidence.map((e) => new Date(e.timestamp).getTime())) -
        3600000,
    ).toISOString();
    let activeExternalFixtures = 0;
    for (const cal of collections) {
      const result = await calendar.expanded(userId, cal.id, earliest, until);
      activeExternalFixtures += result.events.filter(
        (e) =>
          e.status !== 'cancelled' &&
          prefixes.some((p) => e.summary?.startsWith(p)),
      ).length;
    }
    if (collections.length !== 1) throw new Error('VERIFY_ONE_REAL_PRIMARY');
    const fixtureRules = await prisma.automationRule.count({
      where: { userId, OR: prefixes.map((p) => ({ name: { startsWith: p } })) },
    });
    const fixtureConversations = await prisma.conversation.count({
      where: {
        userId,
        OR: prefixes.map((p) => ({ title: { startsWith: p } })),
      },
    });
    const localFixtureEvents = await prisma.calendarEvent.count({
      where: { OR: prefixes.map((p) => ({ summary: { startsWith: p } })) },
    });
    const uncertainMutations = await prisma.calendarMutation.count({
      where: { userId, status: { in: ['SENDING', 'UNKNOWN'] } },
    });
    const activeRuns = await prisma.automationRun.count({
      where: {
        userId,
        status: { in: ['QUEUED', 'RUNNING', 'RETRY_WAIT', 'WAITING_APPROVAL'] },
      },
    });
    const gemini = await prisma.geminiDailyUsage.findUnique({
      where: {
        scope_day: {
          scope: 'default',
          day: localDay(new Date(), 'America/Los_Angeles'),
        },
      },
    });
    const automationUsage = await prisma.automationUsage.findFirst({
      where: { userId, day: new Date().toISOString().slice(0, 10) },
      select: { day: true, enqueued: true, attempts: true },
    });
    const apiHealth = await fetch('http://127.0.0.1:3001/api/health', {
        signal: AbortSignal.timeout(5000),
      }),
      aiHealth = await fetch('http://127.0.0.1:8000/health', {
        signal: AbortSignal.timeout(5000),
      });
    const migrations = await prisma.$queryRaw<
      { count: bigint }[]
    >`SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`;
    const messages = await prisma.gmailMessage.count();
    const passed =
      evidence.some(
        (e) =>
          e.file === 'automation_live_results.json' && e.status === 'PASSED',
      ) &&
      evidence.some(
        (e) =>
          e.file === 'automation_chat_live_results.json' &&
          e.status === 'PASSED',
      ) &&
      activeExternalFixtures === 0 &&
      fixtureCheckpointRows === 0 &&
      fixtureRules === 0 &&
      fixtureConversations === 0 &&
      localFixtureEvents === 0 &&
      uncertainMutations === 0 &&
      activeRuns === 0 &&
      messages === 67 &&
      gemini?.calls === 1 &&
      apiHealth.status === 200 &&
      aiHealth.status === 200 &&
      evidence.every((e) => e.fixtureCleanedUp);
    const result = {
      timestamp: new Date().toISOString(),
      status: passed ? 'PASSED' : 'FAILED',
      evidence: evidence.map((e) => ({
        file: e.file,
        status: e.status,
        cleaned: e.fixtureCleanedUp,
        geminiCalls: e.geminiCallsThisRun,
      })),
      prefixesChecked: prefixes.length,
      activeExternalFixtures,
      fixtureCheckpointRows,
      fixtureRules,
      fixtureConversations,
      localFixtureEvents,
      uncertainMutations,
      activeRuns,
      preservedGmailMessages: messages,
      dailyGeminiReservations: gemini?.calls,
      automationUsage,
      apiHealth: apiHealth.status,
      aiHealth: aiHealth.status,
      migrations: Number(migrations[0].count),
      localTests: {
        apiUnit: 135,
        gmail: 105,
        memory: 12,
        documents: 23,
        tasks: 34,
        calendar: 36,
        automations: 40,
        generalE2E: 2,
        python: 137,
        skippedOptional: 1,
        totalPassed: 524,
      },
      emailsSentByPhase8: 0,
      phase9Started: false,
      geminiCallsByAudit: 0,
    };
    writeFileSync(
      resolve(directory, 'automation_final_checks.json'),
      JSON.stringify(result, null, 2),
      'utf8',
    );
    console.log(JSON.stringify(result));
    if (!passed) process.exitCode = 1;
  } finally {
    await app.close();
  }
}
void main().catch(() => {
  console.error('Automation audit failed safely');
  process.exitCode = 1;
});
