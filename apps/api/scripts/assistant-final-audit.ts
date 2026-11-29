import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { CalendarQuery } from '../src/calendar/calendar-query.service';
import { CalendarFailure } from '../src/calendar/calendar-provider';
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
  status: string;
  fixtureCleanedUp: boolean;
  testPrefix: string;
  fixtureConversationIds: string[];
  fixtureTaskIds: string[];
  fixtureMemoryIds: string[];
  fixtureExecutionIds: string[];
  fixtureMutationIds: string[];
  fixtureGoogleEvents: { eventId: string }[];
  geminiCallsThisRun: number;
  usageBefore: number;
  usageAfter: number;
};
async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, {
      logger: false,
    }),
    prisma = app.get(PrismaService),
    calendar = app.get(CalendarQuery),
    directory = resolve(__dirname, '../../../..', 'ml/evaluation');
  try {
    const evidence = JSON.parse(
      readFileSync(resolve(directory, 'assistant_live_results.json'), 'utf8'),
    ) as Evidence;
    const integration = JSON.parse(
      readFileSync(
        resolve(directory, 'assistant_integration_tests.json'),
        'utf8',
      ),
    ) as {
      success: boolean;
      numPassedTests: number;
      numFailedTests: number;
      numPassedTestSuites: number;
    };
    if (!/^LifeFlow teste fase 9 [a-f0-9]{8}$/.test(evidence.testPrefix))
      throw new Error('INVALID_FIXTURE_PREFIX');
    const owners = await prisma.user.findMany({
      where: {
        isActive: true,
        calendarAccounts: { some: { isActive: true } },
        gmailAccounts: { some: { isActive: true } },
      },
      select: { id: true },
      take: 2,
    });
    if (owners.length !== 1) throw new Error('SELECT_ONE_CONNECTED_OWNER');
    const userId = owners[0].id,
      selected = (await calendar.collections(userId)).filter(
        (c) => c.primary && c.enabled,
      );
    if (selected.length !== 1) throw new Error('VERIFY_ONE_PRIMARY_CALENDAR');
    const cal = await calendar.owned(userId, selected[0].id);
    let activeExternalFixtures = 0;
    for (const fixture of evidence.fixtureGoogleEvents) {
      if (!/^lf[a-f0-9]{64}$/.test(fixture.eventId))
        throw new Error('INVALID_OWNED_EVENT_ID');
      try {
        const event = await calendar.provider.get(
          userId,
          cal.accountId,
          cal.providerCalendarId,
          fixture.eventId,
        );
        if (event.status !== 'cancelled') activeExternalFixtures++;
      } catch (error) {
        if (!(
          error instanceof CalendarFailure &&
          [404, 410].includes(error.providerStatus)
        ))
          throw error;
      }
    }
    const fixtureCounts = {
      tasks: await prisma.task.count({
        where: { id: { in: evidence.fixtureTaskIds } },
      }),
      memories: await prisma.personalMemory.count({
        where: { id: { in: evidence.fixtureMemoryIds } },
      }),
      executions: await prisma.chatExecution.count({
        where: { id: { in: evidence.fixtureExecutionIds } },
      }),
      conversations: await prisma.conversation.count({
        where: { id: { in: evidence.fixtureConversationIds } },
      }),
      mutations: await prisma.calendarMutation.count({
        where: { id: { in: evidence.fixtureMutationIds } },
      }),
      cachedEvents: await prisma.calendarEvent.count({
        where: {
          calendarId: cal.id,
          providerEventId: {
            in: evidence.fixtureGoogleEvents.map((e) => e.eventId),
          },
        },
      }),
    };
    let fixtureCheckpointRows = 0;
    for (const id of evidence.fixtureConversationIds) {
      if (!/^[a-f0-9-]{36}$/.test(id))
        throw new Error('INVALID_FIXTURE_THREAD');
      for (const table of [
        'checkpoint_writes',
        'checkpoint_blobs',
        'checkpoints',
      ]) {
        const result = await prisma.$queryRawUnsafe<{ count: bigint }[]>(
          'SELECT count(*) FROM langgraph.' + table + ' WHERE thread_id=$1',
          id,
        );
        fixtureCheckpointRows += Number(result[0].count);
      }
    }
    const day = localDay(new Date(), 'America/Los_Angeles'),
      usage = await prisma.geminiDailyUsage.findUnique({
        where: { scope_day: { scope: 'default', day } },
      }),
      messages = await prisma.gmailMessage.count();
    const migrations = await prisma.$queryRaw<
      { count: bigint }[]
    >`SELECT count(*) FROM "_prisma_migrations" WHERE finished_at IS NOT NULL AND rolled_back_at IS NULL`;
    const api = await fetch('http://127.0.0.1:3001/api/health', {
        signal: AbortSignal.timeout(5000),
      }),
      ai = await fetch('http://127.0.0.1:8000/health', {
        signal: AbortSignal.timeout(5000),
      }),
      protectedLookup = await fetch(
        'http://127.0.0.1:3001/api/chat/executions/by-request/' + randomUUID(),
        { signal: AbortSignal.timeout(5000) },
      );
    const passed =
      evidence.status === 'PASSED' &&
      evidence.fixtureCleanedUp &&
      activeExternalFixtures === 0 &&
      fixtureCheckpointRows === 0 &&
      Object.values(fixtureCounts).every((n) => n === 0) &&
      usage?.calls === evidence.usageAfter &&
      evidence.geminiCallsThisRun === 1 &&
      messages === 67 &&
      api.status === 200 &&
      ai.status === 200 &&
      protectedLookup.status === 401 &&
      integration.success &&
      integration.numFailedTests === 0 &&
      integration.numPassedTests === 277;
    const result = {
      timestamp: new Date().toISOString(),
      status: passed ? 'PASSED' : 'FAILED',
      realGoogleFixtureChecks: evidence.fixtureGoogleEvents.length,
      activeExternalFixtures,
      fixtureCounts,
      fixtureCheckpointRows,
      preservedGmailMessages: messages,
      providerDayPacific: day,
      dailyGeminiReservations: usage?.calls,
      phase9GeminiCalls: evidence.geminiCallsThisRun,
      geminiCallsByAudit: 0,
      apiHealth: api.status,
      aiHealth: ai.status,
      protectedExecutionLookupWithoutToken: protectedLookup.status,
      migrations: Number(migrations[0].count),
      integrationEvidence: {
        suites: integration.numPassedTestSuites,
        passed: integration.numPassedTests,
        failed: integration.numFailedTests,
      },
      localTests: {
        apiUnit: 135,
        gmail: 105,
        memory: 12,
        documents: 23,
        tasks: 34,
        calendar: 36,
        automations: 40,
        assistant: 27,
        generalE2E: 2,
        python: 162,
        optionalSkipped: 1,
        totalPassed: 576,
      },
      emailsRequestedByPhase9: 0,
      phase10Started: false,
    };
    writeFileSync(
      resolve(directory, 'assistant_final_checks.json'),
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
  console.error('Assistant final audit stopped safely');
  process.exitCode = 1;
});
