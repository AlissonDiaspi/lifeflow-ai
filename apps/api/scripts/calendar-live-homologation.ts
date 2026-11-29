import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { readFileSync, writeFileSync, mkdirSync, unlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { CalendarQuery } from '../src/calendar/calendar-query.service';
import { CalendarCommands } from '../src/calendar/calendar-commands.service';
import { CalendarFailure } from '../src/calendar/calendar-provider';
import { TasksService } from '../src/tasks/tasks.service';
import { localDay, addLocalDays, localDateTime } from '../src/tasks/task-time';
for (const key of [
  'GMAIL_SYNC_WORKER_ENABLED',
  'GMAIL_PROCESSING_WORKER_ENABLED',
  'GMAIL_DIGEST_WORKER_ENABLED',
  'DOCUMENT_WORKER_ENABLED',
  'PRODUCTIVITY_WORKER_ENABLED',
  'CALENDAR_SYNC_WORKER_ENABLED',
])
  process.env[key] = 'false';
const chat = process.argv.includes('--chat'),
  root = resolve(__dirname, '../../../..'),
  reportPath = join(
    root,
    'ml/evaluation',
    chat ? 'calendar_chat_live_results.json' : 'calendar_live_results.json',
  );
const sessionPath = join(tmpdir(), 'lifeflow-phase7-session.json');
type Session = { accessToken: string; refreshToken: string };
type Proposal = {
  conversationId: string;
  pendingApproval: { id: string; toolName: string };
  mutationId: string;
};
type Receipt = {
  mutationId: string;
  status: string;
  eventId: string;
  action: string;
};
class CheckFailure extends Error {}
async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, {
      logger: false,
    }),
    prisma = app.get(PrismaService),
    calendars = app.get(CalendarQuery),
    commands = app.get(CalendarCommands);
  let session: Session | undefined,
    userId: string | undefined,
    calendarId: string | undefined;
  const report: Record<string, unknown> = {
    timestamp: new Date().toISOString(),
    realGoogleCalendar: true,
    realGemini: chat,
    maximumPlannedGeminiCalls: chat ? 1 : 0,
    emailsRequested: 0,
    checks: [],
  };
  const checks = report.checks as Record<string, unknown>[],
    conversations = new Set<string>(),
    mutations = new Set<string>(),
    taskIds = new Set<string>(),
    created = new Map<string, 'EVENT' | 'SERIES'>(),
    runId = randomUUID(),
    prefix = 'LifeFlow teste fase 7 ' + runId.slice(0, 8);
  const save = () => {
    mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
  };
  const record = (
    step: string,
    passed: boolean,
    extra: Record<string, unknown> = {},
  ) => {
    checks.push({ step, passed, ...extra });
    save();
    console.log(JSON.stringify({ step, passed, ...extra }));
    if (!passed) throw new CheckFailure('CHECK_FAILED');
  };
  const usage = async () =>
    (
      await prisma.geminiDailyUsage.findUnique({
        where: {
          scope_day: {
            scope: 'default',
            day: localDay(new Date(), 'America/Los_Angeles'),
          },
        },
      })
    )?.calls ?? 0;
  let before = 0;
  async function call<T = Record<string, unknown>>(
    path: string,
    method = 'GET',
    body?: unknown,
    retry = true,
  ): Promise<T> {
    const response = await fetch('http://127.0.0.1:3001/api' + path, {
      method,
      headers: {
        Authorization: 'Bearer ' + session!.accessToken,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(65000),
    });
    if (response.status === 401 && retry && session?.refreshToken) {
      const refreshed = await fetch('http://127.0.0.1:3001/api/auth/refresh', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken: session.refreshToken }),
        signal: AbortSignal.timeout(15000),
      });
      if (!refreshed.ok) throw new CheckFailure('LOGIN_REQUIRED');
      session = (await refreshed.json()) as Session;
      writeFileSync(sessionPath, JSON.stringify(session), 'utf8');
      return call(path, method, body, false);
    }
    if (!response.ok) {
      let code = 'HTTP_' + response.status;
      try {
        const data = (await response.json()) as { code?: string };
        if (data.code && /^[A-Z_]+$/.test(data.code)) code = data.code;
      } catch {
        /* no sensitive response text */
      }
      throw new CheckFailure(code);
    }
    return (await response.json()) as T;
  }
  async function proposal(tool: string, data: Record<string, unknown>) {
    const p = await call<Proposal>('/calendar/proposals', 'POST', {
      tool,
      args: { data },
    });
    conversations.add(p.conversationId);
    mutations.add(p.mutationId);
    return p;
  }
  async function approve(p: Proposal) {
    const planned = await prisma.calendarMutation.findUniqueOrThrow({
      where: { id: p.mutationId },
    });
    if (planned.kind === 'CREATE') {
      const body = planned.body as { payload?: { recurrence?: string[] } };
      created.set(
        planned.providerEventId,
        body.payload?.recurrence?.length ? 'SERIES' : 'EVENT',
      );
    }
    const result = await call<{ mutation: Receipt }>(
      '/calendar/approvals/' + p.pendingApproval.id + '/decision',
      'POST',
      { approved: true },
    );
    if (result.mutation.status !== 'SUCCEEDED')
      throw new CheckFailure('CALENDAR_WRITE_NOT_CONFIRMED');
    return result.mutation;
  }
  async function remove(eventId: string, scope: 'EVENT' | 'SERIES' = 'EVENT') {
    const p = await proposal('calendar_delete', { calendarId, eventId, scope });
    await approve(p);
    created.delete(eventId);
  }
  async function synchronize() {
    await call('/calendar/calendars/' + calendarId + '/sync', 'POST', {});
    const until = Date.now() + 90000;
    while (Date.now() < until) {
      const c = await prisma.calendarCollection.findUniqueOrThrow({
        where: { id: calendarId! },
      });
      if (c.syncStatus === 'FAILED')
        throw new CheckFailure(c.lastError ?? 'SYNC_FAILED');
      if (c.syncStatus === 'COMPLETED' && !c.syncRequested) return c;
      await new Promise((r) => setTimeout(r, 1500));
    }
    throw new CheckFailure('SYNC_TIMEOUT');
  }
  try {
    before = await usage();
    report.usageBefore = before;
    if (chat && before >= 20) throw new CheckFailure('NO_GEMINI_ALLOWANCE');
    session = JSON.parse(
      readFileSync(sessionPath, 'utf8').replace(/^\uFEFF/, ''),
    ) as Session;
    userId = (await call<{ id: string }>('/auth/me')).id;
    const choices = await call<
      {
        id: string;
        primary: boolean;
        enabled: boolean;
        accessRole: string;
        timezone: string;
      }[]
    >('/calendar/calendars');
    const target = choices.find(
      (c) => c.primary && c.enabled && c.accessRole === 'owner',
    );
    if (!target) throw new CheckFailure('SELECT_OWN_PRIMARY_CALENDAR');
    calendarId = target.id;
    const day = addLocalDays(localDay(new Date(), target.timezone), 1),
      start = localDateTime(day, '00:00', target.timezone).toISOString(),
      end = localDateTime(
        addLocalDays(day, 7),
        '00:00',
        target.timezone,
      ).toISOString();
    const suggested = await call<{
      available: boolean;
      suggestions: { start: string; end: string }[];
    }>('/calendar/suggestions', 'POST', { start, end, minutes: 30 });
    if (!suggested.available || !suggested.suggestions.length)
      throw new CheckFailure('NO_VERIFIED_FREE_SLOT');
    const slot = suggested.suggestions[0];
    record('real_calendar_connection_and_suggestions', true, {
      calendarCount: choices.length,
      selectedOwnerCalendar: true,
    });
    if (chat) {
      const task = await call<{ task: { id: string } }>('/tasks', 'POST', {
        title: prefix + ' tarefa',
        estimateMinutes: 25,
      });
      taskIds.add(task.task.id);
      type Chat = {
        conversationId: string;
        status: string;
        pendingApproval?: {
          id: string;
          toolName: string;
          preview?: unknown;
        } | null;
        assistantMessage?: { content: string } | null;
      };
      const pending = await call<Chat>('/chat/messages', 'POST', {
        message:
          'Agende a tarefa real de ID ' +
          task.task.id +
          ' no calendário local de ID ' +
          calendarId +
          ', começando exatamente em ' +
          slot.start +
          '. Use a estimativa da tarefa para a duração, sem convidados e sem lembretes por e-mail. Prepare a aprovação antes de escrever no Google.',
      });
      conversations.add(pending.conversationId);
      report.syntheticAssistantReply =
        pending.assistantMessage?.content ?? null;
      record(
        'real_gemini_calendar_proposal',
        pending.status === 'pending_approval' &&
          pending.pendingApproval?.toolName === 'calendar_from_task',
        {
          status: pending.status,
          tool: pending.pendingApproval?.toolName ?? null,
        },
      );
      const approvalId = pending.pendingApproval!.id,
        m = await prisma.calendarMutation.findUniqueOrThrow({
          where: { approvalId },
        });
      mutations.add(m.id);
      record(
        'calendar_preview_without_external_write',
        m.status === 'PENDING' && Boolean(pending.pendingApproval!.preview),
      );
      created.set(m.providerEventId, 'EVENT');
      const decided = await call<Chat>(
        '/chat/approvals/' + approvalId + '/decision',
        'POST',
        { approved: true },
      );
      const receipt = await call<Receipt>('/calendar/mutations/' + m.id);
      if (receipt.status === 'SUCCEEDED') created.set(receipt.eventId, 'EVENT');
      record(
        'real_calendar_tool_commit_after_approval',
        receipt.status === 'SUCCEEDED' &&
          decided.status === 'completed' &&
          Boolean(
            decided.assistantMessage?.content.includes('Compromisso criado'),
          ),
      );
      const external = await calendars.read(
        userId,
        calendarId,
        receipt.eventId,
      );
      record(
        'real_task_event_time_and_privacy',
        external.title === prefix + ' tarefa' &&
          new Date(external.start?.dateTime ?? '').getTime() ===
            new Date(slot.start).getTime() &&
          external.isPrivate &&
          external.reminders?.useDefault === false,
      );
      const approval = await prisma.toolApproval.findUniqueOrThrow({
        where: { id: approvalId },
      });
      const replay = await commands.execute(
        userId,
        pending.conversationId,
        approvalId,
        approval.toolName,
        approval.arguments as Record<string, unknown>,
      );
      record(
        'calendar_approved_replay_uses_same_receipt',
        replay.status === 'SUCCEEDED' && replay.eventId === receipt.eventId,
      );
      await prisma.toolApproval.update({
        where: { id: approvalId },
        data: { status: 'FAILED' },
      });
      report.recoveryFaultInjection =
        'Only this test approval was marked FAILED after confirmed commit. Real checkpoint response is recovered without repeating the Calendar write.';
      const recovered = await call<Chat>(
        '/chat/approvals/' + approvalId + '/recover',
        'POST',
        {},
      );
      record(
        'real_calendar_checkpoint_response_recovery',
        recovered.status === 'completed' && (await usage()) - before === 1,
      );
      record(
        'one_gemini_request_for_entire_chat_flow',
        (await usage()) - before === 1,
        { callsUsed: (await usage()) - before },
      );
    } else {
      const p = await proposal('calendar_create', {
        calendarId,
        event: {
          title: prefix,
          start: slot.start,
          end: new Date(
            new Date(slot.start).getTime() + 25 * 60000,
          ).toISOString(),
          timezone: target.timezone,
          reminderMinutes: [10],
        },
      });
      const mutation = await prisma.calendarMutation.findUniqueOrThrow({
        where: { id: p.mutationId },
      });
      record(
        'rest_proposal_is_pending_without_write',
        mutation.status === 'PENDING',
      );
      const first = await approve(p);
      created.set(first.eventId, 'EVENT');
      const owned = await calendars.owned(userId, calendarId);
      const body = await calendars.provider.get(
        userId,
        owned.accountId,
        owned.providerCalendarId,
        first.eventId,
      );
      record(
        'real_create_no_guests_no_email_reminders',
        body.summary === prefix &&
          !body.attendees?.length &&
          body.reminders?.useDefault === false &&
          Boolean(
            body.reminders.overrides?.some(
              (r) => r.method === 'popup' && r.minutes === 10,
            ),
          ) &&
          !body.reminders.overrides?.some((r) => r.method === 'email'),
      );
      const initial = await synchronize();
      record(
        'real_initial_sync_and_token',
        (await prisma.calendarEvent.count({
          where: { calendarId, providerEventId: first.eventId },
        })) === 1 && !!initial.syncToken,
        {
          cacheCount: await prisma.calendarEvent.count({
            where: { calendarId },
          }),
        },
      );
      const updated = await approve(
        await proposal('calendar_update', {
          calendarId,
          eventId: first.eventId,
          changes: { title: prefix + ' revisado' },
        }),
      );
      record(
        'real_update_with_etag',
        updated.status === 'SUCCEEDED' &&
          (await calendars.read(userId, calendarId, first.eventId)).title ===
            prefix + ' revisado',
      );
      const incremental = await synchronize();
      record(
        'real_incremental_sync',
        Boolean(incremental.syncToken) &&
          (
            await prisma.calendarEvent.findUniqueOrThrow({
              where: {
                calendarId_providerEventId: {
                  calendarId,
                  providerEventId: first.eventId,
                },
              },
            })
          ).summary ===
            prefix + ' revisado',
      );
      const busy = await call<{
        available: boolean;
        busy: { start: string; end: string }[];
      }>('/calendar/availability', 'POST', {
        start: slot.start,
        end: slot.end,
      });
      record(
        'real_conflict_detection',
        busy.available &&
          busy.busy.some(
            (b) =>
              new Date(b.start) <= new Date(slot.start) &&
              new Date(b.end) > new Date(slot.start),
          ),
      );
      const rejected = await proposal('calendar_delete', {
        calendarId,
        eventId: first.eventId,
      });
      await call(
        '/calendar/approvals/' + rejected.pendingApproval.id + '/decision',
        'POST',
        { approved: false },
      );
      record(
        'real_rejection_preserves_event',
        (await calendars.read(userId, calendarId, first.eventId)).status !==
          'cancelled',
      );
      const recurrenceStart = new Date(
          new Date(slot.start).getTime() + 7 * 86400000,
        ).toISOString(),
        recurrenceEnd = new Date(
          new Date(recurrenceStart).getTime() + 15 * 60000,
        ).toISOString();
      const recurring = await approve(
        await proposal('calendar_create', {
          calendarId,
          allowConflict: true,
          event: {
            title: prefix + ' recorrente',
            start: recurrenceStart,
            end: recurrenceEnd,
            timezone: target.timezone,
            transparency: 'transparent',
            recurrence: { frequency: 'DAILY', count: 2 },
          },
        }),
      );
      created.set(recurring.eventId, 'SERIES');
      const occurrenceWindowEnd = new Date(
        new Date(recurrenceStart).getTime() + 3 * 86400000,
      ).toISOString();
      const expanded = await calendars.list(
        userId,
        calendarId,
        recurrenceStart,
        occurrenceWindowEnd,
      );
      const instances = expanded.events.filter(
        (e) => e.recurringEventId === recurring.eventId,
      );
      record('real_recurring_event_expansion', instances.length === 2);
      const instanceDelete = await approve(
        await proposal('calendar_delete', {
          calendarId,
          eventId: instances[0].id,
          scope: 'INSTANCE',
        }),
      );
      const afterInstance = await calendars.list(
        userId,
        calendarId,
        recurrenceStart,
        occurrenceWindowEnd,
      );
      record(
        'real_instance_cancellation',
        instanceDelete.status === 'SUCCEEDED' &&
          afterInstance.events.filter(
            (e) => e.recurringEventId === recurring.eventId,
          ).length === 1,
      );
      const allDay = await approve(
        await proposal('calendar_create', {
          calendarId,
          allowConflict: true,
          event: {
            title: prefix + ' dia inteiro',
            allDay: true,
            start: day,
            end: addLocalDays(day, 1),
            timezone: target.timezone,
            transparency: 'transparent',
          },
        }),
      );
      created.set(allDay.eventId, 'EVENT');
      const allDayEvent = await calendars.read(
        userId,
        calendarId,
        allDay.eventId,
      );
      record(
        'real_all_day_exclusive_end',
        allDayEvent.start?.date === day &&
          allDayEvent.end?.date === addLocalDays(day, 1),
      );
      const gmail = await prisma.gmailMessage.findFirst({
        where: { gmailAccount: { userId, isActive: true } },
        select: { id: true },
      });
      if (!gmail) throw new CheckFailure('NO_REAL_GMAIL_SOURCE');
      const fromMail = await proposal('calendar_from_gmail', {
        calendarId,
        sourceId: gmail.id,
        title: prefix + ' origem Gmail',
        start: new Date(
          new Date(slot.start).getTime() + 14 * 86400000,
        ).toISOString(),
        allowConflict: true,
      });
      await call(
        '/calendar/approvals/' + fromMail.pendingApproval.id + '/decision',
        'POST',
        { approved: false },
      );
      record('real_gmail_bridge_preview_and_rejection', true, {
        messageContentNotRecorded: true,
      });
      await remove(first.eventId);
      const task = await call<{ task: { id: string } }>('/tasks', 'POST', {
        title: prefix + ' tarefa',
        estimateMinutes: 25,
        isPrivate: true,
      });
      taskIds.add(task.task.id);
      const scheduled = await approve(
        await proposal('calendar_from_task', {
          calendarId,
          sourceId: task.task.id,
          start: slot.start,
        }),
      );
      created.set(scheduled.eventId, 'EVENT');
      record('real_task_calendar_scheduling', scheduled.status === 'SUCCEEDED');
      const plan = await call<{
        calendarAvailable: boolean;
        calendarScheduledTasks: number;
        days: { slots: { taskId: string }[] }[];
      }>(
        '/tasks/plan?period=week&start=' +
          localDay(new Date(slot.start), target.timezone),
      );
      record(
        'real_planner_considers_calendar_and_avoids_duplicate_task',
        plan.calendarAvailable &&
          plan.calendarScheduledTasks >= 1 &&
          !plan.days.some((d) =>
            d.slots.some((s) => s.taskId === task.task.id),
          ),
      );
      await remove(scheduled.eventId);
      await remove(recurring.eventId, 'SERIES');
      await remove(allDay.eventId);
      await synchronize();
      record(
        'real_delete_and_incremental_tombstones',
        (
          await prisma.calendarEvent.findUniqueOrThrow({
            where: {
              calendarId_providerEventId: {
                calendarId,
                providerEventId: first.eventId,
              },
            },
          })
        ).status === 'cancelled',
      );
      record('no_gemini_consumed', (await usage()) === before);
    }
    report.status = 'PASSED';
  } catch (error) {
    report.status = 'FAILED';
    report.failure =
      error instanceof CheckFailure ? error.message : 'LOCAL_EXECUTION_ERROR';
    process.exitCode = 1;
  } finally {
    const cleanupErrors: string[] = [];
    if (userId && calendarId) {
      for (const [id, scope] of [...created]) {
        try {
          const cal = await calendars.owned(userId, calendarId),
            event = await calendars.provider.get(
              userId,
              cal.accountId,
              cal.providerCalendarId,
              id,
            );
          if (event.status === 'cancelled') {
            created.delete(id);
            continue;
          }
          if (
            !event.summary?.startsWith(prefix) ||
            event.attendees?.length ||
            !mutations.has(
              event.extendedProperties?.private?.lifeflowMutation ?? '',
            )
          ) {
            cleanupErrors.push('TEST_EVENT_CHANGED_BY_USER');
            continue;
          }
          await remove(id, scope);
        } catch (error) {
          if (
            error instanceof CalendarFailure &&
            [404, 410].includes(error.providerStatus)
          ) {
            const unresolved = await prisma.calendarMutation.count({
              where: {
                id: { in: [...mutations] },
                providerEventId: id,
                status: { in: ['UNKNOWN', 'SENDING'] },
              },
            });
            if (!unresolved) {
              created.delete(id);
              continue;
            }
          }
          cleanupErrors.push('CALENDAR_EVENT_CLEANUP_NOT_CONFIRMED');
        }
      }
      for (const id of taskIds) {
        try {
          const task = await prisma.task.findFirst({ where: { id, userId } });
          if (task) {
            if (task.title !== prefix + ' tarefa' || task.version !== 1) {
              cleanupErrors.push('TEST_TASK_CHANGED_BY_USER');
              continue;
            }
            await app.get(TasksService).remove(userId, id, task.version);
          }
        } catch {
          cleanupErrors.push('TASK_CLEANUP_NOT_CONFIRMED');
        }
      }
      if (!cleanupErrors.length) {
        for (const conversationId of conversations) {
          for (const table of [
            'checkpoint_writes',
            'checkpoint_blobs',
            'checkpoints',
          ])
            await prisma.$executeRawUnsafe(
              'DELETE FROM langgraph.' + table + ' WHERE thread_id=$1',
              conversationId,
            );
          await prisma.conversation.deleteMany({
            where: { id: conversationId, userId },
          });
        }
      }
    }
    report.fixtureCleanedUp = created.size === 0 && cleanupErrors.length === 0;
    report.cleanupErrors = cleanupErrors;
    report.fixtureEventsRemaining = created.size;
    report.runId = runId;
    report.testPrefix = prefix;
    report.mutationIds = [...mutations];
    report.fixtureConversationIds = [...conversations];
    if (cleanupErrors.length) {
      report.status = 'INCOMPLETE';
      process.exitCode = 1;
    }
    if (chat && session?.refreshToken) {
      try {
        await call('/auth/logout', 'POST', {
          refreshToken: session.refreshToken,
        });
        unlinkSync(sessionPath);
        report.temporarySessionRemoved = true;
      } catch {
        report.temporarySessionRemoved = false;
      }
    }
    report.usageAfter = await usage();
    report.geminiCallsThisRun = Number(report.usageAfter) - before;
    report.monetaryCostUsd = null;
    save();
    console.log(
      JSON.stringify({
        status: report.status,
        geminiCallsThisRun: report.geminiCallsThisRun,
        fixtureCleanedUp: report.fixtureCleanedUp,
        report: reportPath,
      }),
    );
    await app.close();
  }
}
void main().catch(() => {
  console.error('Calendar live verification failed safely');
  process.exitCode = 1;
});
