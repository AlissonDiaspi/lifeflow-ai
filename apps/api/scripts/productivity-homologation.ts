import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'node:crypto';
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve, join, dirname } from 'node:path';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { TasksService } from '../src/tasks/tasks.service';
import { DocumentsService } from '../src/documents/documents.service';
import { DocumentsWorker } from '../src/documents/documents-worker';
import { localDay, addLocalDays, localDateTime } from '../src/tasks/task-time';
import { Prisma } from '../generated/prisma/client';
process.env.GMAIL_SYNC_WORKER_ENABLED = 'false';
process.env.GMAIL_PROCESSING_WORKER_ENABLED = 'false';
process.env.GMAIL_DIGEST_WORKER_ENABLED = 'false';
process.env.DOCUMENT_WORKER_ENABLED = 'false';
process.env.PRODUCTIVITY_WORKER_ENABLED = 'false';
const real = process.argv.includes('--real-gemini');
const root = resolve(__dirname, '../../../..'),
  reportPath = join(
    root,
    'ml/evaluation',
    real
      ? 'productivity_live_results.json'
      : 'productivity_worker_results.json',
  );
const pacificDay = () => localDay(new Date(), 'America/Los_Angeles');
class VerificationError extends Error {}
async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: false,
  });
  const prisma = app.get(PrismaService),
    tasks = app.get(TasksService),
    documents = app.get(DocumentsService),
    documentWorker = app.get(DocumentsWorker),
    config = app.get(ConfigService),
    jwt = app.get(JwtService);
  const runId = randomUUID(),
    email = 'productivity-check-' + runId + '@example.test';
  let userId: string | undefined, access: string | undefined;
  let temporaryRealTask: { id: string; userId: string } | undefined;
  const report: Record<string, unknown> = {
    timestamp: new Date().toISOString(),
    realProvider: real,
    syntheticAccount: true,
    maximumPlannedProviderCalls: real ? 1 : 0,
    emailsSent: 0,
    checks: [],
  };
  const checks = report.checks as Record<string, unknown>[];
  const save = () => {
    mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
  };
  const record = (
    step: string,
    passed: boolean,
    detail: Record<string, unknown> = {},
  ) => {
    checks.push({ step, passed, ...detail });
    save();
    console.log(JSON.stringify({ step, passed, ...detail }));
    if (!passed) throw new VerificationError('CHECK_FAILED');
  };
  const usage = async () =>
    (
      await prisma.geminiDailyUsage.findUnique({
        where: { scope_day: { scope: 'default', day: pacificDay() } },
      })
    )?.calls ?? 0;
  const before = await usage();
  report.usageBefore = before;
  async function call<T = Record<string, unknown>>(
    path: string,
    method = 'GET',
    body?: unknown,
  ) {
    const response = await fetch('http://127.0.0.1:3001/api' + path, {
      method,
      headers: {
        Authorization: 'Bearer ' + access,
        ...(body ? { 'Content-Type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(65000),
    });
    if (!response.ok) throw new VerificationError('HTTP_' + response.status);
    return (await response.json()) as T;
  }
  async function waitFor<T>(
    lookup: () => Promise<T | undefined>,
    timeout = 20000,
  ) {
    const until = Date.now() + timeout;
    while (Date.now() < until) {
      const found = await lookup();
      if (found) return found;
      await new Promise((r) => setTimeout(r, 500));
    }
    throw new VerificationError('WORKER_TIMEOUT');
  }
  try {
    if (real && before >= 20)
      throw new VerificationError('NO_GEMINI_ALLOWANCE');
    const user = await prisma.user.create({
      data: {
        email,
        name: 'Public productivity fixture',
        passwordHash: 'disabled-fixture-login',
      },
    });
    userId = user.id;
    const session = await prisma.session.create({
      data: {
        userId,
        refreshTokenHash: randomUUID(),
        expiresAt: new Date(Date.now() + 10 * 60000),
      },
    });
    access = await jwt.signAsync(
      { sub: userId, sid: session.id, type: 'access' },
      {
        secret: config.getOrThrow<string>('JWT_ACCESS_SECRET'),
        expiresIn: 600,
        algorithm: 'HS256',
      },
    );
    if (real) {
      const tomorrow = addLocalDays(localDay(new Date(), 'America/Bahia'), 1),
        dueAt = localDateTime(tomorrow, '10:00', 'America/Bahia').toISOString(),
        remindAt = localDateTime(
          tomorrow,
          '09:00',
          'America/Bahia',
        ).toISOString();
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
          'Crie uma tarefa real com o título exato "Homologação Fase 6", prioridade alta, categoria Homologação, estimativa de 25 minutos, prazo amanhã às 10h no horário da Bahia e lembrete amanhã às 9h. Aguarde minha aprovação antes de criar.',
      });
      report.syntheticAssistantReply =
        pending.assistantMessage?.content ?? null;
      record(
        'real_gemini_natural_language_proposal',
        pending.status === 'pending_approval' &&
          pending.pendingApproval?.toolName === 'task_create',
        {
          status: pending.status,
          tool: pending.pendingApproval?.toolName ?? null,
        },
      );
      const approvalId = pending.pendingApproval!.id;
      record(
        'preview_without_mutation',
        (await prisma.task.count({ where: { userId } })) === 0 &&
          Boolean(pending.pendingApproval!.preview),
      );
      const decided = await call<Chat>(
        '/chat/approvals/' + approvalId + '/decision',
        'POST',
        { approved: true },
      );
      const receipt = await call<{ result: { id: string; action: string } }>(
        '/tasks/approvals/' + approvalId + '/receipt',
      );
      const created = await prisma.task.findFirstOrThrow({
        where: { id: receipt.result.id, userId },
        include: { category: true },
      });
      record(
        'approved_real_tool_execution',
        decided.status === 'completed' &&
          receipt.result.action === 'CREATED' &&
          created.title === 'Homologação Fase 6' &&
          created.priority === 'HIGH' &&
          created.estimateMinutes === 25 &&
          created.category?.name === 'Homologação',
      );
      record(
        'relative_dates_resolved_in_bahia',
        created.dueAt?.toISOString() === dueAt &&
          created.remindAt?.toISOString() === remindAt,
        {
          timezone: 'America/Bahia',
          expectedDueAt: dueAt,
          actualDueAt: created.dueAt?.toISOString(),
          expectedRemindAt: remindAt,
          actualRemindAt: created.remindAt?.toISOString(),
        },
      );
      record(
        'receipt_without_second_gemini_request',
        (await usage()) - before === 1 &&
          Boolean(decided.assistantMessage?.content.includes('Tarefa criada')),
        { callsUsed: (await usage()) - before },
      );
      // Replay the same signed approved command through the real gateway: receipt only, no second mutation.
      const approval = await prisma.toolApproval.findUniqueOrThrow({
          where: { id: approvalId },
        }),
        capability = await jwt.signAsync(
          {
            type: 'gmail-tool-context',
            userId,
            conversationId: pending.conversationId,
            approvalId,
          },
          { expiresIn: 60, algorithm: 'HS256' },
        );
      const replay = await fetch(
        'http://127.0.0.1:3001/api/internal/productivity/tools/task_create',
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-internal-api-key': config.getOrThrow<string>(
              'AI_SERVICE_INTERNAL_API_KEY',
            ),
            'x-gmail-capability': capability,
          },
          body: JSON.stringify({ args: approval.arguments }),
        },
      );
      record(
        'durable_approved_replay_is_idempotent',
        replay.ok &&
          (await prisma.task.count({ where: { userId } })) === 1 &&
          (await prisma.taskCommandReceipt.count({ where: { approvalId } })) ===
            1,
      );
      await prisma.toolApproval.update({
        where: { id: approvalId },
        data: { status: 'FAILED' },
      });
      report.recoveryFaultInjection =
        'Only this synthetic approval was marked FAILED after a confirmed commit; recovery reads the real LangGraph checkpoint without replaying the mutation.';
      const recovered = await call<Chat>(
        '/chat/approvals/' + approvalId + '/recover',
        'POST',
        {},
      );
      record(
        'real_checkpoint_response_recovery',
        recovered.status === 'completed' &&
          (await prisma.task.count({ where: { userId } })) === 1 &&
          (await usage()) - before === 1,
      );
    } else {
      const settings = await call('/tasks/settings', 'PATCH', {
        workdays: [0, 1, 2, 3, 4, 5, 6],
        dailyMinutes: 60,
      });
      record(
        'partial_settings_preserve_timezone',
        settings.timezone === 'America/Bahia',
      );
      type Created = { task: { id: string; title: string; version: number } };
      const parent = await call<Created>('/tasks', 'POST', {
          title: 'Fixture project',
          categoryName: 'Homologação',
        }),
        child = await call<Created>('/tasks', 'POST', {
          title: 'Fixture subtask',
          parentId: parent.task.id,
          priority: 'HIGH',
          estimateMinutes: 45,
          dueAt: new Date(Date.now() + 3600000).toISOString(),
          remindAt: new Date(Date.now() - 1000).toISOString(),
        });
      const notification = await waitFor(async () => {
        const rows = await call<{ id: string; task: { id: string } }[]>(
          '/tasks/notifications',
        );
        return rows.find((n) => n.task.id === child.task.id);
      });
      record('real_background_reminder', Boolean(notification));
      await call(
        '/tasks/notifications/' + notification.id + '/read',
        'PATCH',
        {},
      );
      const notes = await call<{ id: string; readAt: string | null }[]>(
        '/tasks/notifications',
      );
      record(
        'notification_read',
        Boolean(notes.find((n) => n.id === notification.id)?.readAt),
      );
      await call('/tasks/' + child.task.id, 'PATCH', {
        version: 1,
        status: 'DONE',
      });
      await call('/tasks/' + parent.task.id, 'PATCH', {
        version: 1,
        status: 'DONE',
      });
      record(
        'real_crud_hierarchy_and_history',
        (await call<unknown[]>('/tasks/history')).length >= 4,
      );
      const series = await call<{ id: string }>('/tasks/series', 'POST', {
        frequency: 'DAILY',
        startsAt: new Date(Date.now() + 60000).toISOString(),
        task: { title: 'Recurring public fixture', estimateMinutes: 15 },
      });
      const generated = await waitFor(async () => {
        const count = await prisma.task.count({
          where: { userId, seriesId: series.id },
        });
        return count >= 7 ? count : undefined;
      });
      record('real_background_occurrence_generation', generated >= 7, {
        generated,
      });
      await call('/tasks/routines', 'POST', {
        name: 'Public routine',
        frequency: 'DAILY',
        startsAt: new Date(Date.now() + 120000).toISOString(),
        steps: [
          { title: 'Read public notes', estimateMinutes: 10 },
          { title: 'Review plan', estimateMinutes: 10 },
        ],
      });
      const plan = await call<{ calendarAvailable: boolean; days: unknown[] }>(
        '/tasks/plan?period=week',
      );
      record(
        'weekly_planner_calendar_truth',
        plan.calendarAvailable === false && plan.days.length === 7,
      );
      const memory = await prisma.personalMemory.create({
        data: {
          userId,
          kind: 'FACT',
          key: 'public-task',
          content: 'Review public report',
          contentHash: 'public-fixture',
          status: 'ACTIVE',
          isPrivate: true,
        },
      });
      const promoted = await call<Created>('/tasks/from-source', 'POST', {
        kind: 'MEMORY',
        id: memory.id,
      });
      const privateTask = await prisma.task.findUniqueOrThrow({
        where: { id: promoted.task.id },
      });
      record(
        'real_memory_source_privacy',
        privateTask.isPrivate &&
          privateTask.sourceReference === 'memory:' + memory.id,
      );
      const content = Buffer.from(
        'Public document fixture. Review the project report.',
      );
      const doc = await documents.upload(userId, {
        originalname: 'productivity-fixture.txt',
        mimetype: 'text/plain',
        buffer: content,
        size: content.length,
      } as Express.Multer.File);
      await documentWorker.processOne([doc.documentId]);
      const revision = await prisma.documentRevision.findFirstOrThrow({
        where: { documentId: doc.documentId },
      });
      record(
        'real_document_local_extraction',
        revision.status === 'READY' || revision.status === 'INDEXED',
      );
      const source = await call<Created>('/tasks/from-source', 'POST', {
        kind: 'DOCUMENT',
        id: doc.documentId,
        title: 'Review public project report',
      });
      record(
        'real_document_to_task',
        (await prisma.task.findUniqueOrThrow({ where: { id: source.task.id } }))
          .sourceKind === 'DOCUMENT',
      );
      // Bridge an already synchronized real Gmail message. No Google request and no message contents in the report.
      const message = await prisma.gmailMessage.findFirst({
        where: {
          gmailAccount: {
            isActive: true,
            user: {
              isActive: true,
              email: { not: { endsWith: '@example.test' } },
            },
          },
          analysis: { not: Prisma.DbNull },
          contentHash: { not: null },
          analyzedHash: { not: null },
        },
        include: { gmailAccount: { select: { userId: true } } },
      });
      if (message) {
        const linked = await tasks.fromSource(message.gmailAccount.userId, {
          kind: 'GMAIL',
          id: message.id,
          title: 'Homologação fase 6 — ponte Gmail',
        });
        if (!linked.deduplicated)
          temporaryRealTask = {
            id: linked.task.id,
            userId: linked.task.userId,
          };
        record(
          'cached_real_gmail_to_task',
          linked.task.sourceKind === 'GMAIL' &&
            linked.task.sourceId === message.id,
          {
            source:
              'Previously synchronized real Gmail message; no new Gmail API request',
            createdTemporaryTask: !linked.deduplicated,
          },
        );
      } else
        record('cached_real_gmail_to_task', false, {
          reason: 'No previously synchronized real message found',
        });
      record('no_gemini_consumed', (await usage()) === before);
    }
    report.status = 'PASSED';
  } catch (error) {
    report.status = 'FAILED';
    report.failure =
      error instanceof VerificationError
        ? error.message
        : 'LOCAL_EXECUTION_ERROR';
    process.exitCode = 1;
  } finally {
    if (temporaryRealTask)
      await tasks.remove(temporaryRealTask.userId, temporaryRealTask.id, 1);
    if (userId) {
      for (const doc of await prisma.document.findMany({
        where: { userId },
        select: { id: true },
      })) {
        await documents.remove(userId, doc.id);
        await documentWorker.processOne([doc.id]);
      }
      for (const conversation of await prisma.conversation.findMany({
        where: { userId },
        select: { id: true },
      }))
        for (const table of [
          'checkpoint_writes',
          'checkpoint_blobs',
          'checkpoints',
        ])
          await prisma.$executeRawUnsafe(
            'DELETE FROM langgraph.' + table + ' WHERE thread_id=$1',
            conversation.id,
          );
      await prisma.task.updateMany({
        where: { userId },
        data: { parentId: null },
      });
      await prisma.user.deleteMany({ where: { id: userId, email } });
      report.fixtureCleanedUp = !(await prisma.user.findUnique({
        where: { id: userId },
      }));
    }
    report.usageAfter = await usage();
    report.providerCallsThisRun = Number(report.usageAfter) - before;
    report.globalDailyLimit = 20;
    save();
    console.log(
      JSON.stringify({
        status: report.status,
        providerCallsThisRun: report.providerCallsThisRun,
        callsToday: report.usageAfter,
        fixtureCleanedUp: report.fixtureCleanedUp,
        report: reportPath,
      }),
    );
    await app.close();
  }
}
void main().catch(() => {
  console.error('Productivity verification failed safely');
  process.exitCode = 1;
});
