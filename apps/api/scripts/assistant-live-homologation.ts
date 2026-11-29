import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { writeFileSync, mkdirSync, existsSync, copyFileSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { randomUUID } from 'node:crypto';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { Prisma } from '../generated/prisma/client';
import { ChatService } from '../src/chat/chat.service';
import { CalendarQuery } from '../src/calendar/calendar-query.service';
import { CalendarCommands } from '../src/calendar/calendar-commands.service';
import { CalendarFailure } from '../src/calendar/calendar-provider';
import { TasksService, commandHash } from '../src/tasks/tasks.service';
import { MemoryService } from '../src/memory/memory.service';
import { addLocalDays, localDay, localDateTime } from '../src/tasks/task-time';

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
type Plan = {
  schemaVersion: string;
  day: string;
  status: string;
  sources: { calendar: { status: string }; gmail: { status: string } };
  conflicts: unknown[];
  emailDeadlines: { sourceId: string }[];
  preferences: { reference: string }[];
  actionsExecuted: unknown[];
  plan: {
    days: {
      slots: { taskId: string; start: string; end: string; minutes: number }[];
    }[];
  };
};
async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, {
      logger: false,
    }),
    prisma = app.get(PrismaService),
    chat = app.get(ChatService),
    calendar = app.get(CalendarQuery),
    commands = app.get(CalendarCommands),
    tasks = app.get(TasksService),
    memories = app.get(MemoryService);
  const path = resolve(
    __dirname,
    '../../../..',
    'ml/evaluation/assistant_live_results.json',
  );
  if (existsSync(path)) {
    let n = 1;
    while (existsSync(path.replace('_results.json', '_attempt' + n + '.json')))
      n++;
    copyFileSync(path, path.replace('_results.json', '_attempt' + n + '.json'));
  }
  const prefix = 'LifeFlow teste fase 9 ' + randomUUID().slice(0, 8),
    startedAt = new Date();
  const report: Record<string, unknown> = {
    timestamp: startedAt,
    status: 'RUNNING',
    testPrefix: prefix,
    realGemini: true,
    realGoogleCalendar: true,
    realGmailAnalysis: true,
    maximumPlannedGeminiCalls: 1,
    emailsRequested: 0,
    checks: [],
    events: [],
  };
  const conversations = new Set<string>(),
    taskIds = new Set<string>(),
    memoryIds = new Set<string>(),
    executionIds = new Set<string>(),
    mutationIds = new Set<string>(),
    created = new Map<string, { mutationId: string; etag?: string | null }>(),
    ledger = new Map<string, { mutationId: string; etag?: string | null }>();
  let userId: string | undefined,
    calendarId: string | undefined,
    setupConversation: string | undefined,
    before = 0;
  const providerDay = localDay(new Date(), 'America/Los_Angeles');
  const usage = async () =>
    (
      await prisma.geminiDailyUsage.findUnique({
        where: { scope_day: { scope: 'default', day: providerDay } },
      })
    )?.calls ?? 0;
  const save = () => {
    report.fixtureConversationIds = [...conversations];
    report.fixtureTaskIds = [...taskIds];
    report.fixtureMemoryIds = [...memoryIds];
    report.fixtureExecutionIds = [...executionIds];
    report.fixtureMutationIds = [...mutationIds];
    report.fixtureGoogleEvents = [...ledger].map(([eventId, data]) => ({
      eventId,
      ...data,
    }));
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(report, null, 2), 'utf8');
  };
  const check = (
    step: string,
    passed: boolean,
    details: Record<string, unknown> = {},
  ) => {
    (report.checks as unknown[]).push({ step, passed, ...details });
    save();
    console.log(JSON.stringify({ step, passed, ...details }));
    if (!passed) throw new Error('CHECK_FAILED');
  };
  function requireFixture(condition: boolean, code: string): asserts condition {
    if (!condition) throw new Error(code);
  }
  const remoteOrMissing = async (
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
  const propose = async (tool: string, data: Record<string, unknown>) => {
    const proposal = await commands.propose(
      userId!,
      tool,
      { data },
      setupConversation,
    );
    conversations.add(proposal.conversationId);
    mutationIds.add(proposal.mutationId);
    const mutation = await prisma.calendarMutation.findUniqueOrThrow({
      where: { id: proposal.mutationId },
    });
    if (mutation.kind === 'CREATE') {
      created.set(mutation.providerEventId, { mutationId: mutation.id });
      ledger.set(mutation.providerEventId, { mutationId: mutation.id });
    }
    save();
    return { proposal, mutation };
  };
  const approve = async (item: Awaited<ReturnType<typeof propose>>) => {
    const response = await commands.decideLocal(
      userId!,
      item.proposal.pendingApproval.id,
      true,
    );
    requireFixture(
      response.mutation.status === 'SUCCEEDED',
      'GOOGLE_WRITE_UNCONFIRMED',
    );
    if (item.mutation.kind === 'CREATE') {
      const cached = await prisma.calendarEvent.findUniqueOrThrow({
        where: {
          calendarId_providerEventId: {
            calendarId: calendarId!,
            providerEventId: item.mutation.providerEventId,
          },
        },
      });
      created.set(item.mutation.providerEventId, {
        mutationId: item.mutation.id,
        etag: cached.etag,
      });
      ledger.set(
        item.mutation.providerEventId,
        created.get(item.mutation.providerEventId)!,
      );
      save();
    }
    return response.mutation;
  };
  const baselineMessages = await prisma.gmailMessage.count(),
    baselineTasks = await prisma.task.count(),
    baselineMemories = await prisma.personalMemory.count();
  try {
    before = await usage();
    report.usageBefore = before;
    report.providerDay = providerDay;
    requireFixture(before < 20, 'NO_GEMINI_ALLOWANCE');
    const owners = await prisma.user.findMany({
      where: {
        isActive: true,
        gmailAccounts: { some: { isActive: true } },
        calendarAccounts: { some: { isActive: true } },
      },
      select: { id: true },
      take: 2,
    });
    requireFixture(owners.length === 1, 'SELECT_ONE_CONNECTED_OWNER');
    userId = owners[0].id;
    requireFixture(
      (await prisma.automationRule.count({
        where: { userId, enabled: true },
      })) === 0,
      'ACTIVE_AUTOMATIONS_REQUIRE_NONINVASIVE_FIXTURES',
    );
    const settings = await tasks.settings(userId),
      day = addLocalDays(localDay(new Date(), settings.timezone), 1);
    const calendars = await calendar.collections(userId),
      target = calendars.find(
        (c) => c.primary && c.enabled && c.accessRole === 'owner',
      );
    requireFixture(!!target, 'SELECT_OWN_PRIMARY');
    calendarId = target.id;
    const realDeadline = await prisma.gmailMessage.findFirst({
      where: {
        gmailAccount: { userId, isActive: true },
        processingStatus: 'COMPLETED',
        contentHash: { not: null },
        analyzedHash: { equals: prisma.gmailMessage.fields.contentHash },
        deadlineAt: {
          lt: localDateTime(addLocalDays(day, 1), '00:00', settings.timezone),
        },
        actionResolvedAt: null,
      },
      select: { id: true },
    });
    requireFixture(!!realDeadline, 'NO_REAL_ANALYZED_DEADLINE');
    setupConversation = (
      await prisma.conversation.create({
        data: { userId, title: prefix + ' fixtures' },
      })
    ).id;
    conversations.add(setupConversation);
    for (const [index, priority] of ['URGENT', 'HIGH'].entries()) {
      const result = await tasks.create(userId, {
        title: prefix + ' tarefa ' + index,
        priority,
        estimateMinutes: 15,
        dueAt: localDateTime(day, '16:00', settings.timezone).toISOString(),
      });
      taskIds.add(result.task.id);
      save();
    }
    const memory = await memories.create(userId, {
      kind: 'PREFERENCE',
      content:
        'Prefiro organizar o dia de trabalho com foco de manhã. Preferências de planejamento para amanhã. ' +
        prefix,
      key: 'phase9:' + randomUUID(),
      importance: 1,
      isPrivate: false,
    });
    memoryIds.add(memory.memory.id);
    save();
    const start = localDateTime(day, '09:00', settings.timezone),
      end = localDateTime(day, '10:30', settings.timezone);
    await approve(
      await propose('calendar_create', {
        calendarId,
        event: {
          title: prefix + ' conflito A',
          start: start.toISOString(),
          end: localDateTime(day, '10:00', settings.timezone).toISOString(),
          visibility: 'private',
          reminderMinutes: [],
        },
        allowConflict: true,
      }),
    );
    await approve(
      await propose('calendar_create', {
        calendarId,
        event: {
          title: prefix + ' conflito B',
          start: localDateTime(day, '09:30', settings.timezone).toISOString(),
          end: end.toISOString(),
          visibility: 'private',
          reminderMinutes: [],
        },
        allowConflict: true,
      }),
    );
    const conversation = (
      await prisma.conversation.create({
        data: { userId, title: prefix + ' chat' },
      })
    ).id;
    conversations.add(conversation);
    save();
    const requestId = randomUUID(),
      message =
        'Organize meu dia de amanhã, ' +
        day +
        ', no fuso ' +
        settings.timezone +
        '. Use central_plan uma única vez com day ' +
        day +
        ' para consultar agenda Google, tarefas, prazos de e-mails já analisados e preferências; identifique conflitos e apresente sugestões com fontes. Não execute alterações; qualquer aplicação posterior deve aguardar aprovação própria.';
    const result = await chat.sendMessage(
      userId,
      { conversationId: conversation, requestId, message },
      (event) => {
        (report.events as unknown[]).push(event);
        if (typeof event.executionId === 'string')
          executionIds.add(event.executionId);
        save();
      },
    );
    const output = result as typeof result & {
      executionId: string;
      structuredOutput?: Plan;
      orchestration?: { route: string };
    };
    executionIds.add(output.executionId);
    const plan = output.structuredOutput;
    check(
      'real_supervisor_and_internal_sse',
      output.status === 'completed' &&
        output.orchestration?.route === 'planning' &&
        (report.events as { event: string }[]).some(
          (e) => e.event === 'agent.routed',
        ) &&
        (
          report.events as {
            event: string;
            tool_name?: string;
            status?: string;
          }[]
        ).some(
          (e) =>
            e.event === 'agent.tool_executed' &&
            e.tool_name === 'central_plan' &&
            e.status === 'success',
        ),
    );
    check(
      'structured_four_source_plan',
      !!plan &&
        plan.schemaVersion === 'central-plan-v1' &&
        plan.day === day &&
        plan.sources.calendar.status === 'LIVE' &&
        plan.sources.gmail.status === 'LOCAL_ANALYZED_SAMPLE' &&
        plan.emailDeadlines.some((m) => m.sourceId === realDeadline.id) &&
        plan.preferences.some((m) =>
          memoryIds.has(m.reference.replace('memory:', '')),
        ),
      {
        observedDay: plan?.day,
        conflictIntervals: plan?.conflicts.length,
        realDeadlineReferenced: plan?.emailDeadlines.some(
          (m) => m.sourceId === realDeadline.id,
        ),
      },
    );
    requireFixture(!!plan, 'STRUCTURED_PLAN_REQUIRED');
    const slots = plan.plan.days.flatMap((d) => d.slots),
      ownSlot = slots.find((s) => taskIds.has(s.taskId) && s.minutes >= 15);
    check(
      'real_conflicts_and_suggestions_without_mutation',
      plan.conflicts.length > 0 &&
        plan.actionsExecuted.length === 0 &&
        !!ownSlot &&
        slots.every(
          (s) => new Date(s.end) <= start || new Date(s.start) >= end,
        ),
      { ownTaskSlots: slots.filter((s) => taskIds.has(s.taskId)).length },
    );
    const repeated = await chat.sendMessage(userId, {
      conversationId: conversation,
      requestId,
      message,
    });
    check(
      'request_id_reuses_committed_response',
      commandHash((repeated as typeof output).structuredOutput) ===
        commandHash(plan) && (await usage()) - before === 1,
    );
    const cached = await prisma.chatExecution.findUniqueOrThrow({
      where: { id: output.executionId },
    });
    const originalMessageIds = (
      await prisma.chatMessage.findMany({
        where: { conversationId: conversation },
        select: { id: true },
      })
    ).map((m) => m.id);
    requireFixture(
      originalMessageIds.length === 2,
      'EXPECTED_ONLY_FIXTURE_MESSAGES',
    );
    // Controlled failure only in this artificial execution's local delivery state.
    // Keep the actual completed LangGraph checkpoint and reconstruct from it without another model/tool call.
    await prisma.$transaction(async (tx) => {
      await tx.chatMessage.deleteMany({
        where: { id: { in: originalMessageIds }, conversationId: conversation },
      });
      await tx.chatExecution.update({
        where: { id: cached.id },
        data: {
          status: 'FAILED',
          response: Prisma.DbNull,
          inputText: message,
          errorCode: 'CONTROLLED_FIXTURE_DELIVERY_FAILURE',
        },
      });
    });
    const recovered = await chat.recoverExecution(userId, cached.id);
    check(
      'real_completed_checkpoint_recovery_without_replay',
      recovered.status === 'completed' &&
        (await prisma.chatMessage.count({
          where: { conversationId: conversation },
        })) === 2 &&
        (await usage()) - before === 1,
      {
        controlledFailure:
          'Only own fixture messages and delivery row were rewound; real completed LangGraph checkpoint retained',
      },
    );
    requireFixture(!!ownSlot, 'VERIFIED_TASK_SLOT_REQUIRED');
    const negative = await propose('calendar_from_task', {
      calendarId,
      sourceId: ownSlot.taskId,
      start: ownSlot.start,
      end: ownSlot.end,
    });
    const declined = await commands.decideLocal(
      userId,
      negative.proposal.pendingApproval.id,
      false,
    );
    created.delete(negative.mutation.providerEventId);
    check(
      'negative_application_approval_does_not_write_google',
      declined.mutation.status === 'CANCELLED',
    );
    const positive = await propose('calendar_from_task', {
      calendarId,
      sourceId: ownSlot.taskId,
      start: ownSlot.start,
      end: ownSlot.end,
    });
    const cal = await calendar.owned(userId, calendarId);
    check(
      'plan_application_stays_pending_before_approval',
      positive.mutation.status === 'PENDING' &&
        !(await remoteOrMissing(
          cal.accountId,
          cal.providerCalendarId,
          positive.mutation.providerEventId,
        )),
    );
    const applied = await approve(positive),
      approval = await prisma.toolApproval.findUniqueOrThrow({
        where: { id: positive.proposal.pendingApproval.id },
      });
    const replay = await commands.execute(
      userId,
      approval.conversationId,
      approval.id,
      approval.toolName,
      approval.arguments as Record<string, unknown>,
    );
    check(
      'positive_application_approval_and_idempotent_google_receipt',
      applied.status === 'SUCCEEDED' && replay.eventId === applied.eventId,
    );
    check('single_gemini_request_for_phase9', (await usage()) - before === 1, {
      geminiCalls: (await usage()) - before,
    });
    report.status = 'PASSED';
  } catch (error) {
    report.status = 'FAILED';
    report.code =
      error instanceof CalendarFailure
        ? error.code
        : error instanceof Error && /^[A-Z_]+$/.test(error.message)
          ? error.message
          : 'ASSISTANT_LIVE_FAILED';
    process.exitCode = 1;
  } finally {
    const errors: string[] = [];
    if (userId) {
      for (const [eventId, expected] of created) {
        try {
          const cal = await calendar.owned(userId, calendarId!),
            remote = await remoteOrMissing(
              cal.accountId,
              cal.providerCalendarId,
              eventId,
            ),
            mutation = await prisma.calendarMutation.findUniqueOrThrow({
              where: { id: expected.mutationId },
            });
          if (mutation.status === 'UNKNOWN')
            requireFixture(
              (await commands.reconcile(userId, mutation.id)).status ===
                'SUCCEEDED',
              'UNKNOWN_FIXTURE_MUST_BE_RECONCILED',
            );
          if (remote && remote.status !== 'cancelled') {
            requireFixture(
              remote.summary?.startsWith(prefix) === true &&
                remote.extendedProperties?.private?.lifeflowMutation ===
                  expected.mutationId &&
                (!expected.etag || remote.etag === expected.etag),
              'EXTERNAL_FIXTURE_CHANGED',
            );
            await approve(
              await propose('calendar_delete', {
                calendarId,
                eventId,
                scope: 'EVENT',
              }),
            );
            const after = await remoteOrMissing(
              cal.accountId,
              cal.providerCalendarId,
              eventId,
            );
            requireFixture(
              !after || after.status === 'cancelled',
              'EXTERNAL_DELETE_UNCONFIRMED',
            );
          }
          await prisma.calendarEvent.deleteMany({
            where: { calendarId, providerEventId: eventId },
          });
          created.delete(eventId);
        } catch {
          errors.push('GOOGLE_FIXTURE_CLEANUP_UNCONFIRMED');
        }
      }
      if (!errors.length) {
        for (const id of taskIds) {
          const removed = await prisma.task.deleteMany({
            where: {
              id,
              userId,
              title: { startsWith: prefix },
              version: 1,
              children: { none: {} },
            },
          });
          if (removed.count !== 1) errors.push('TASK_FIXTURE_CHANGED');
          else
            await prisma.taskEvent.deleteMany({
              where: { userId, taskRef: id },
            });
        }
        for (const id of memoryIds) {
          const own = await prisma.personalMemory.findFirst({
            where: { id, userId, version: 1, content: { contains: prefix } },
          });
          if (!own) errors.push('MEMORY_FIXTURE_CHANGED');
          else await memories.remove(userId, id);
        }
      }
      if (!errors.length) {
        for (const id of conversations) {
          requireFixture(
            !!(await prisma.conversation.findFirst({
              where: { id, userId, title: { startsWith: prefix } },
              select: { id: true },
            })),
            'FIXTURE_CONVERSATION_OWNERSHIP',
          );
          for (const table of [
            'checkpoint_writes',
            'checkpoint_blobs',
            'checkpoints',
          ])
            await prisma.$executeRawUnsafe(
              'DELETE FROM langgraph.' + table + ' WHERE thread_id=$1',
              id,
            );
        }
        await prisma.chatExecution.deleteMany({
          where: {
            id: { in: [...executionIds] },
            userId,
            conversationId: { in: [...conversations] },
          },
        });
        await prisma.conversation.deleteMany({
          where: {
            id: { in: [...conversations] },
            userId,
            title: { startsWith: prefix },
          },
        });
      }
    }
    report.usageAfter = await usage();
    report.geminiCallsThisRun = (report.usageAfter as number) - before;
    report.messagesBefore = baselineMessages;
    report.messagesAfter = await prisma.gmailMessage.count();
    report.taskCountBefore = baselineTasks;
    report.taskCountAfter = await prisma.task.count();
    report.memoryCountBefore = baselineMemories;
    report.memoryCountAfter = await prisma.personalMemory.count();
    report.fixtureExternalEventsRemaining = created.size;
    report.fixtureExecutionsRemaining = await prisma.chatExecution.count({
      where: { id: { in: [...executionIds] } },
    });
    report.fixtureConversationsRemaining = await prisma.conversation.count({
      where: { id: { in: [...conversations] } },
    });
    report.cleanupErrors = errors;
    report.fixtureCleanedUp =
      !errors.length &&
      created.size === 0 &&
      report.fixtureExecutionsRemaining === 0 &&
      report.fixtureConversationsRemaining === 0 &&
      report.taskCountAfter === baselineTasks &&
      report.memoryCountAfter === baselineMemories;
    report.applicationEntryPoint =
      'Owned application services; real internal SSE and signed tool callback; no public login/session fabricated';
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
  console.error('Assistant homologation stopped safely');
  process.exitCode = 1;
});
