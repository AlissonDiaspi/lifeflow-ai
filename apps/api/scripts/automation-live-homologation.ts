import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { AutomationsService } from '../src/automations/automations.service';
import { CalendarQuery } from '../src/calendar/calendar-query.service';
import { CalendarCommands } from '../src/calendar/calendar-commands.service';
import { CalendarFailure } from '../src/calendar/calendar-provider';
import { ChatService } from '../src/chat/chat.service';
import { AutomationCommands } from '../src/automations/automation-commands.service';
import { localDay } from '../src/tasks/task-time';

// This process schedules no work. The separate API process must run the real worker.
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
const chat = process.argv.includes('--chat');
const reportPath = resolve(
  __dirname,
  '../../../..',
  'ml/evaluation',
  chat ? 'automation_chat_live_results.json' : 'automation_live_results.json',
);
type Check = { step: string; passed: boolean; [key: string]: unknown };
async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: false,
  });
  const prisma = app.get(PrismaService),
    service = app.get(AutomationsService),
    calendar = app.get(CalendarQuery),
    commands = app.get(CalendarCommands);
  const runId = randomUUID(),
    prefix = 'LifeFlow teste fase 8 ' + runId.slice(0, 8),
    startedAt = new Date();
  const report: Record<string, unknown> = {
    timestamp: startedAt,
    testPrefix: prefix,
    status: 'RUNNING',
    realGoogleCalendar: !chat,
    realGmailAnalysis: !chat,
    realGemini: chat,
    maxPlannedGeminiCalls: chat ? 1 : 0,
    emailsRequested: 0,
    checks: [],
  };
  const checks = report.checks as Check[],
    rules = new Set<string>(),
    conversations = new Set<string>(),
    mutations = new Set<string>(),
    events = new Map<string, string>(),
    createdGoogleEvents = new Map<string, string>(),
    createdTasks = new Set<string>(),
    sourceEvents = new Set<string>();
  let userId: string | undefined,
    calendarId: string | undefined,
    before = 0;
  const day = localDay(new Date(), 'America/Los_Angeles');
  const usage = async () =>
    (
      await prisma.geminiDailyUsage.findUnique({
        where: { scope_day: { scope: 'default', day } },
      })
    )?.calls ?? 0;
  const save = () => {
    mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
  };
  const record = (
    step: string,
    passed: boolean,
    details: Record<string, unknown> = {},
  ) => {
    checks.push({ step, passed, ...details });
    save();
    console.log(JSON.stringify({ step, passed, ...details }));
    if (!passed) throw new Error('CHECK_FAILED');
  };
  const awaitRun = async (id: string) => {
    const until = Date.now() + 100000;
    while (Date.now() < until) {
      const row = await service.run(userId!, id);
      if (
        [
          'SUCCEEDED',
          'SKIPPED',
          'FAILED',
          'WAITING_APPROVAL',
          'CANCELLED',
          'REJECTED',
        ].includes(row.status)
      )
        return row;
      if (row.status === 'RETRY_WAIT')
        throw new Error(row.lastError ?? 'LIVE_PROVIDER_RETRY_WAIT');
      await new Promise((resolve) => setTimeout(resolve, 1000));
    }
    throw new Error('REAL_WORKER_TIMEOUT');
  };
  const createRule = async (
    action: string,
    trigger = 'SCHEDULE',
    accountId?: string,
  ) => {
    const rule = await service.create(userId!, {
      name: prefix + ' ' + action + '-' + rules.size,
      action,
      trigger,
      ...(accountId ? { accountId } : {}),
      ...(action === 'EMAIL_DIGEST'
        ? { conditions: { importantOnly: true } }
        : {}),
      ...(action === 'WEEKLY_PLAN'
        ? { frequency: 'WEEKLY', weekday: 0, hour: 8 }
        : {}),
    });
    rules.add(rule.id);
    return rule;
  };
  function requireFixture(condition: boolean, code: string): asserts condition {
    if (!condition) throw new Error(code);
  }
  const readGoogleOrMissing = async (
    accountId: string,
    providerCalendarId: string,
    eventId: string,
  ) => {
    try {
      return await calendar.provider.get(
        userId!,
        accountId,
        providerCalendarId,
        eventId,
      );
    } catch (error) {
      if (
        error instanceof CalendarFailure &&
        [404, 410].includes(error.providerStatus)
      )
        return null;
      throw error;
    }
  };
  const calendarMutation = async (
    tool: string,
    data: Record<string, unknown>,
  ) => {
    const proposal = await commands.propose(
      userId!,
      tool,
      { data },
      [...conversations][0],
    );
    conversations.add(proposal.conversationId);
    mutations.add(proposal.mutationId);
    const mutation = await prisma.calendarMutation.findUniqueOrThrow({
      where: { id: proposal.mutationId },
    });
    if (tool === 'calendar_create') {
      events.set(mutation.providerEventId, mutation.id);
      createdGoogleEvents.set(mutation.providerEventId, mutation.id);
    }
    report.fixtureGoogleEvents = [...createdGoogleEvents].map(
      ([eventId, mutationId]) => ({
        eventId,
        mutationId,
      }),
    );
    report.fixtureCalendarMutationIds = [...mutations];
    report.fixtureConversationIds = [...conversations];
    save();
    const result = await commands.decideLocal(
      userId!,
      proposal.pendingApproval.id,
      true,
    );
    if (result.mutation.status !== 'SUCCEEDED')
      throw new Error('CALENDAR_WRITE_UNCONFIRMED');
    return result.mutation;
  };
  const baselineMessages = await prisma.gmailMessage.count(),
    baselineTaskIds = new Set(
      (await prisma.task.findMany({ select: { id: true } })).map((t) => t.id),
    );
  const baselineEventIds = new Set(
    (await prisma.automationEvent.findMany({ select: { id: true } })).map(
      (e) => e.id,
    ),
  );
  try {
    before = await usage();
    report.usageBefore = before;
    report.providerDay = day;
    const owners = await prisma.user.findMany({
      where: {
        isActive: true,
        gmailAccounts: { some: { isActive: true } },
        calendarAccounts: { some: { isActive: true } },
      },
      select: { id: true },
      take: 2,
    });
    if (owners.length !== 1) throw new Error('SELECT_ONE_REAL_CONNECTED_OWNER');
    userId = owners[0].id;
    if ((await service.list(userId)).length > 12)
      throw new Error('INSUFFICIENT_FIXTURE_RULE_CAPACITY');
    if (chat) {
      if (before >= 20) throw new Error('NO_GEMINI_ALLOWANCE');
      const chatService = app.get(ChatService);
      const conversation = await prisma.conversation.create({
        data: { userId, title: prefix },
      });
      conversations.add(conversation.id);
      report.fixtureConversationIds = [...conversations];
      save();
      const pending = await chatService.sendMessage(userId, {
        conversationId: conversation.id,
        message:
          'Crie uma automação chamada "' +
          prefix +
          '" para sugerir o planejamento da minha próxima semana todo domingo às 08:00 no fuso America/Bahia, com avisos internos no LifeFlow. Use automation_create com trigger SCHEDULE e action WEEKLY_PLAN, frequency WEEKLY, weekday 0, hour 8 e minute 0. Prepare a aprovação antes de cadastrar; não execute nem agende eventos agora.',
      });
      record(
        'real_gemini_proposes_rule_without_creating_it',
        pending.status === 'pending_approval' &&
          pending.pendingApproval?.toolName === 'automation_create' &&
          (await prisma.automationRule.count({
            where: { userId, name: prefix },
          })) === 0,
        { tool: pending.pendingApproval?.toolName ?? null },
      );
      const approvalId = pending.pendingApproval!.id;
      const approved = await chatService.decideApproval(userId, approvalId, {
        approved: true,
      });
      const receipt = await prisma.taskCommandReceipt.findUniqueOrThrow({
        where: { approvalId },
      });
      const receiptValue = receipt.result as { id: string };
      rules.add(receiptValue.id);
      record(
        'approved_rule_and_local_receipt',
        approved.status === 'completed' &&
          'assistantMessage' in approved &&
          approved.assistantMessage?.content.includes('Automação criada') ===
            true &&
          (
            await prisma.automationRule.findUniqueOrThrow({
              where: { id: receiptValue.id },
            })
          ).enabled,
      );
      const approval = await prisma.toolApproval.findUniqueOrThrow({
        where: { id: approvalId },
      });
      const repeated = await app
        .get(AutomationCommands)
        .execute(
          userId,
          conversation.id,
          approvalId,
          approval.toolName,
          approval.arguments as Record<string, unknown>,
        );
      record(
        'same_approval_reuses_atomic_receipt',
        JSON.stringify(repeated) === JSON.stringify(receipt.result),
      );
      await prisma.toolApproval.update({
        where: { id: approvalId },
        data: { status: 'FAILED' },
      });
      const recovered = await chatService.recoverApproval(userId, approvalId);
      record(
        'real_checkpoint_recovery_no_new_rule',
        recovered.status === 'completed' &&
          (await prisma.automationRule.count({
            where: { id: receiptValue.id },
          })) === 1,
        {
          controlledFailure:
            'Only fixture approval status changed after committed receipt; no provider outage simulated',
        },
      );
      record(
        'one_gemini_request_for_complete_chat_flow',
        (await usage()) - before === 1,
        { geminiCalls: (await usage()) - before },
      );
    } else {
      const account = await prisma.gmailAccount.findFirstOrThrow({
        where: { userId, isActive: true },
      });
      const selected = await calendar.collections(userId),
        target = selected.find(
          (c) => c.primary && c.enabled && c.accessRole === 'owner',
        );
      if (!target) throw new Error('SELECT_OWN_PRIMARY_CALENDAR');
      calendarId = target.id;
      const source = await prisma.gmailMessage.findFirst({
        where: {
          gmailAccountId: account.id,
          deadlineAt: { not: null },
          processingStatus: 'COMPLETED',
          analyzedHash: { equals: prisma.gmailMessage.fields.contentHash },
          actionResolvedAt: null,
        },
        orderBy: { receivedAt: 'desc' },
      });
      if (!source) throw new Error('NO_REAL_ANALYZED_DEADLINE_SOURCE');
      const digestRule = await createRule(
        'EMAIL_DIGEST',
        'SCHEDULE',
        account.id,
      );
      const weekRule = await createRule('WEEKLY_PLAN');
      const conflictRule = await createRule('CHECK_CONFLICTS');
      const eventRule = await createRule('CHECK_CONFLICTS', 'CALENDAR_CHANGED');
      const rejectRule = await createRule(
        'SUGGEST_TASK',
        'GMAIL_DEADLINE',
        account.id,
      );
      const approveRule = await createRule(
        'SUGGEST_TASK',
        'GMAIL_DEADLINE',
        account.id,
      );
      const convo = await prisma.conversation.create({
        data: { userId, title: prefix },
      });
      conversations.add(convo.id);
      const firstStart = new Date(Date.now() + 3 * 3600000),
        firstEnd = new Date(firstStart.getTime() + 3600000);
      await calendarMutation('calendar_create', {
        calendarId,
        event: {
          title: prefix + ' A',
          start: firstStart.toISOString(),
          end: firstEnd.toISOString(),
          visibility: 'private',
          reminderMinutes: [],
        },
        allowConflict: true,
      });
      await calendarMutation('calendar_create', {
        calendarId,
        event: {
          title: prefix + ' B',
          start: new Date(firstStart.getTime() + 15 * 60000).toISOString(),
          end: firstEnd.toISOString(),
          visibility: 'private',
          reminderMinutes: [],
        },
        allowConflict: true,
      });
      record(
        'two_private_scratch_events_confirmed_in_google',
        events.size === 2,
        { externalCreates: events.size, guests: 0, sendUpdates: 'none' },
      );
      // Advance only this fixture's first due time, so no overnight wait or clock substitution is needed.
      await prisma.automationRule.update({
        where: { id: digestRule.id },
        data: { nextRunAt: new Date(Date.now() - 1000) },
      });
      const dueUntil = Date.now() + 30000;
      let scheduledId: string | undefined;
      while (Date.now() < dueUntil && !scheduledId) {
        scheduledId = (
          await prisma.automationRun.findFirst({
            where: { ruleId: digestRule.id },
          })
        )?.id;
        if (!scheduledId)
          await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      if (!scheduledId) throw new Error('REAL_SCHEDULER_TIMEOUT');
      const digest = await awaitRun(scheduledId),
        digestResult = digest.result as {
          total: number;
          highlights: unknown[];
          summaryType: string;
        };
      record(
        'real_background_scheduler_and_digest_delivery',
        digest.status === 'SUCCEEDED' &&
          digestResult.summaryType === 'extractive' &&
          (await prisma.automationNotice.count({
            where: { runId: digest.id },
          })) === 1,
        {
          fixtureFirstDueAdvanced: true,
          periodHours: 24,
          realImportantMessagesInPeriod: digestResult.total,
          highlights: digestResult.highlights.length,
          oneScheduledRun:
            (await prisma.automationRun.count({
              where: { ruleId: digestRule.id },
            })) === 1,
        },
      );
      const planRun = await service.manual(
          userId,
          weekRule.id,
          runId + '-plan',
        ),
        plan = await awaitRun(planRun.id);
      record(
        'weekly_plan_uses_real_calendar_reads',
        plan.status === 'SUCCEEDED' &&
          (plan.result as { plan: { calendarAvailable: boolean } }).plan
            .calendarAvailable,
      );
      const conflictRun = await service.manual(
        userId,
        conflictRule.id,
        runId + '-conflicts',
      );
      const same = await service.manual(
        userId,
        conflictRule.id,
        runId + '-conflicts',
      );
      const conflict = await awaitRun(conflictRun.id),
        conflictValue = conflict.result as {
          pairs: {
            first: { eventId: string; title: string };
            second: { eventId: string; title: string };
          }[];
          total: number;
        };
      record(
        'positive_real_google_conflict_alert',
        conflict.status === 'SUCCEEDED' &&
          conflictValue.pairs.some(
            (p) =>
              events.has(p.first.eventId) &&
              events.has(p.second.eventId) &&
              p.first.title === 'Compromisso privado',
          ),
        {
          duplicatesReuseRun: same.id === conflictRun.id,
          conflicts: conflictValue.total,
        },
      );
      const eventUntil = Date.now() + 30000;
      let eventRunId: string | undefined;
      while (Date.now() < eventUntil && !eventRunId) {
        eventRunId = (
          await prisma.automationRun.findFirst({
            where: { ruleId: eventRule.id },
          })
        )?.id;
        if (!eventRunId)
          await new Promise((resolve) => setTimeout(resolve, 1000));
      }
      record(
        'real_calendar_mutation_outbox_dispatched_by_worker',
        Boolean(eventRunId),
      );
      if (eventRunId) await awaitRun(eventRunId);
      const rejectedRun = await service.recheck(
          userId,
          rejectRule.id,
          source.id,
        ),
        acceptedRun = await service.recheck(userId, approveRule.id, source.id);
      if (rejectedRun.eventId) sourceEvents.add(rejectedRun.eventId);
      if (acceptedRun.eventId) sourceEvents.add(acceptedRun.eventId);
      const rejectedPreview = await awaitRun(rejectedRun.id),
        acceptedPreview = await awaitRun(acceptedRun.id);
      record(
        'real_existing_gmail_deadline_becomes_human_proposals',
        rejectedPreview.status === 'WAITING_APPROVAL' &&
          acceptedPreview.status === 'WAITING_APPROVAL' &&
          (await prisma.task.count({
            where: { id: { notIn: [...baselineTaskIds] } },
          })) === 0,
        {
          triggerMode:
            'Explicit recheck of existing real analysis; no incoming message or Gemini analysis fabricated',
        },
      );
      const negative = await service.decide(userId, rejectedRun.id, false);
      record(
        'negative_human_decision_has_no_task_effect',
        negative.status === 'REJECTED' &&
          (await prisma.task.count({
            where: { id: { notIn: [...baselineTaskIds] } },
          })) === 0,
      );
      const positive = await service.decide(userId, acceptedRun.id, true),
        value = positive.result as { taskId: string; deduplicated: boolean };
      if (!baselineTaskIds.has(value.taskId)) createdTasks.add(value.taskId);
      const duplicate = await service.decide(userId, acceptedRun.id, true);
      record(
        'positive_human_decision_creates_one_idempotent_task',
        positive.status === 'SUCCEEDED' &&
          (duplicate.result as { taskId: string }).taskId === value.taskId &&
          Boolean(
            await prisma.task.findFirst({
              where: {
                id: value.taskId,
                userId,
                sourceKind: 'GMAIL',
                sourceId: source.id,
              },
            }),
          ),
        {
          temporaryNewTasks: createdTasks.size,
          existingTaskReused: value.deduplicated,
        },
      );
      const notice = await prisma.automationNotice.findUniqueOrThrow({
        where: { runId: acceptedRun.id },
      });
      record(
        'approved_notice_stops_requesting_approval',
        (notice.payload as { approvalRequired: boolean; approved: boolean })
          .approvalRequired === false &&
          (notice.payload as { approved: boolean }).approved === true,
      );
      const cancelledRun = await service.manual(
          userId,
          weekRule.id,
          runId + '-cancel',
        ),
        cancelled = await service.cancel(userId, cancelledRun.id);
      record('durable_cancellation', cancelled.status === 'CANCELLED');
      record('all_routines_used_zero_gemini', (await usage()) === before, {
        geminiCalls: (await usage()) - before,
      });
    }
    report.status = 'PASSED';
  } catch (error) {
    report.status = 'FAILED';
    report.code =
      error instanceof CalendarFailure
        ? error.code
        : error instanceof Error && /^[A-Z_]+$/.test(error.message)
          ? error.message
          : 'AUTOMATION_LIVE_FAILED';
    process.exitCode = 1;
  } finally {
    const cleanupErrors: string[] = [];
    if (userId) {
      for (const fixture of await prisma.automationRule.findMany({
        where: { userId, name: { startsWith: prefix } },
        select: { id: true },
      }))
        rules.add(fixture.id);
      // Pause before deleting Calendar fixtures, so cleanup cannot generate new proactive notices.
      for (const id of rules)
        try {
          await service.toggle(userId, id, false);
        } catch {
          cleanupErrors.push('RULE_PAUSE_UNCONFIRMED');
        }
      for (const [eventId, mutationId] of events) {
        try {
          const cal = await calendar.owned(userId, calendarId!);
          const remote = await readGoogleOrMissing(
            cal.accountId,
            cal.providerCalendarId,
            eventId,
          );
          if (remote && remote.status !== 'cancelled') {
            requireFixture(
              remote.summary?.startsWith(prefix) === true &&
                remote.extendedProperties?.private?.lifeflowMutation ===
                  mutationId,
              'TEST_EVENT_CHANGED',
            );
            await calendarMutation('calendar_delete', {
              calendarId,
              eventId,
              scope: 'EVENT',
            });
            const after = await readGoogleOrMissing(
              cal.accountId,
              cal.providerCalendarId,
              eventId,
            );
            requireFixture(
              !after || after.status === 'cancelled',
              'DELETE_UNCONFIRMED',
            );
          }
          await prisma.calendarEvent.deleteMany({
            where: { calendarId, providerEventId: eventId },
          });
          events.delete(eventId);
        } catch {
          cleanupErrors.push('EXTERNAL_FIXTURE_CLEANUP_UNCONFIRMED');
        }
      }
      for (const id of createdTasks) {
        try {
          const deleted = await prisma.task.deleteMany({
            where: {
              id,
              userId,
              sourceKind: 'GMAIL',
              version: 1,
              children: { none: {} },
            },
          });
          requireFixture(deleted.count === 1, 'TEST_TASK_CHANGED');
          await prisma.taskEvent.deleteMany({ where: { userId, taskRef: id } });
          createdTasks.delete(id);
        } catch {
          cleanupErrors.push('TASK_FIXTURE_CLEANUP_UNCONFIRMED');
        }
      }
      if (!cleanupErrors.length) {
        for (const mutationId of mutations) {
          const event = await prisma.automationEvent.findUnique({
            where: { sourceKey: 'calendar-mutation:' + mutationId },
          });
          if (event) sourceEvents.add(event.id);
        }
        await prisma.automationRule.deleteMany({
          where: {
            id: { in: [...rules] },
            userId,
            name: { startsWith: prefix },
          },
        });
        for (const conversationId of conversations) {
          const owned = await prisma.conversation.findFirst({
            where: {
              id: conversationId,
              userId,
              title: { startsWith: prefix },
            },
            select: { id: true },
          });
          if (!owned) continue;
          for (const table of [
            'checkpoint_writes',
            'checkpoint_blobs',
            'checkpoints',
          ])
            await prisma.$executeRawUnsafe(
              'DELETE FROM langgraph.' + table + ' WHERE thread_id=$1',
              conversationId,
            );
        }
        await prisma.conversation.deleteMany({
          where: {
            id: { in: [...conversations] },
            userId,
            title: { startsWith: prefix },
          },
        });
        for (const id of sourceEvents)
          if (!baselineEventIds.has(id))
            await prisma.automationEvent.deleteMany({
              where: { id, userId, runs: { none: {} } },
            });
      }
    }
    report.usageAfter = await usage();
    report.geminiCallsThisRun = (report.usageAfter as number) - before;
    report.messagesBefore = baselineMessages;
    report.messagesAfter = await prisma.gmailMessage.count();
    report.fixtureRulesRemaining = await prisma.automationRule.count({
      where: { id: { in: [...rules] } },
    });
    report.fixtureConversationsRemaining = await prisma.conversation.count({
      where: { id: { in: [...conversations] } },
    });
    report.fixtureExternalEventsRemaining = events.size;
    report.fixtureTasksRemaining = createdTasks.size;
    report.fixtureCleanedUp =
      !cleanupErrors.length &&
      report.fixtureRulesRemaining === 0 &&
      report.fixtureConversationsRemaining === 0 &&
      events.size === 0 &&
      createdTasks.size === 0;
    report.cleanupErrors = cleanupErrors;
    report.applicationEntryPoint =
      'Owned application services; agent callback uses real internal authenticated HTTP; no login/session fabricated';
    if (!report.fixtureCleanedUp) {
      report.status = 'INCOMPLETE_CLEANUP';
      process.exitCode = 1;
    }
    save();
    console.log(
      JSON.stringify({
        status: report.status,
        code: report.code,
        geminiCalls: report.geminiCallsThisRun,
        cleaned: report.fixtureCleanedUp,
      }),
    );
    await app.close();
  }
}
void main().catch(() => {
  console.error('Automation evaluator failed safely');
  process.exitCode = 1;
});
