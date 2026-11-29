import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { AppModule } from '../src/app.module';
import { CalendarQuery } from '../src/calendar/calendar-query.service';
import { CalendarFailure } from '../src/calendar/calendar-provider';
for (const key of [
  'GMAIL_SYNC_WORKER_ENABLED',
  'GMAIL_PROCESSING_WORKER_ENABLED',
  'GMAIL_DIGEST_WORKER_ENABLED',
  'DOCUMENT_WORKER_ENABLED',
  'PRODUCTIVITY_WORKER_ENABLED',
  'CALENDAR_SYNC_WORKER_ENABLED',
])
  process.env[key] = 'false';
async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, {
      logger: false,
    }),
    calendars = app.get(CalendarQuery);
  const report: Record<string, unknown> = {
    timestamp: new Date().toISOString(),
    geminiCalls: 0,
    externalWrites: 0,
  };
  try {
    const accounts = await calendars.prisma.calendarAccount.findMany({
      where: { isActive: true, user: { isActive: true } },
      select: { id: true, userId: true },
    });
    if (accounts.length !== 1) throw new Error('SELECT_ONE_CONNECTED_ACCOUNT');
    const result = await calendars.refresh(accounts[0].userId, accounts[0].id);
    report.status = 'PASSED';
    report.connectedAccounts = 1;
    report.calendarCount = result.length;
    report.selectedCalendars = result.filter((c) => c.enabled).length;
  } catch (error) {
    report.status = 'FAILED';
    report.code =
      error instanceof CalendarFailure
        ? error.code
        : error instanceof Error && /^[A-Z_]+$/.test(error.message)
          ? error.message
          : 'CALENDAR_PREFLIGHT_FAILED';
    process.exitCode = 1;
  } finally {
    const path = resolve(
      __dirname,
      '../../../..',
      'ml/evaluation/calendar_connection_results.json',
    );
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(report, null, 2), 'utf8');
    console.log(JSON.stringify(report));
    await app.close();
  }
}
void main().catch(() => {
  console.error('Calendar preflight failed safely');
  process.exitCode = 1;
});
