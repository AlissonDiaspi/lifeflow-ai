/** Phase 12: synthetic actors through the real API, local fixtures, no Google/Gemini calls. */
import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { randomBytes, randomUUID } from 'node:crypto';
import { chmod, mkdir, readFile, writeFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { DocumentsWorker } from '../src/documents/documents-worker';
import { PrivacyService } from '../src/privacy/privacy.service';
import { GmailDraftsService } from '../src/gmail/gmail-drafts.service';

const root = resolve(process.cwd(), '../..');
const file = resolve(root, '.data/phase12-fixture.json');
const evidence = resolve(root, 'ml/evaluation/frontend_live_results.json');
type Actor = {
  id: string;
  email: string;
  password: string;
  name: string;
  accountId: string;
  messageId: string;
  conversationId: string;
};
type Snapshot = {
  tables: Record<string, { count: number; digest: string }>;
  gemini: number;
  observations: number;
};
type Fixture = {
  version: string;
  createdAt: string;
  before: Snapshot;
  actors: Actor[];
};
const tables = [
  'User',
  'GmailAccount',
  'GmailMessage',
  'GmailThread',
  'GmailReplyDraft',
  'Task',
  'TaskSeries',
  'Routine',
  'Document',
  'DocumentRevision',
  'PersonalMemory',
  'Conversation',
  'ChatMessage',
  'ToolApproval',
  'CalendarAccount',
  'CalendarCollection',
  'CalendarEvent',
  'AutomationRule',
  'AutomationRun',
  'TaskNotification',
  'AutomationNotice',
];
async function main() {
  const action = process.argv[2];
  if (!['seed', 'cleanup', 'audit'].includes(action))
    throw new Error('Choose seed, cleanup or audit');
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: false,
  });
  const prisma = app.get(PrismaService);
  async function snapshot(): Promise<Snapshot> {
    const data: Snapshot = { tables: {}, gemini: 0, observations: 0 };
    for (const table of tables) {
      const rows = await prisma.$queryRawUnsafe<
        { count: number; digest: string }[]
      >(
        `SELECT count(*)::int AS count,md5(coalesce(string_agg(md5(row_to_json(t)::text),'' ORDER BY t.id),'')) AS digest FROM "${table}" t`,
      );
      data.tables[table] = rows[0];
    }
    const budget = await prisma.$queryRaw<
      { calls: number }[]
    >`SELECT coalesce(sum(calls),0)::int AS calls FROM "GeminiDailyUsage"`;
    data.gemini = budget[0].calls;
    data.observations = await prisma.modelObservation.count();
    return data;
  }
  async function json<T>(path: string, body: unknown, token?: string) {
    const r = await fetch('http://127.0.0.1:3001/api/' + path, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(token ? { Authorization: 'Bearer ' + token } : {}),
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(20000),
    });
    if (!r.ok)
      throw new Error(
        'Fixture HTTP ' + r.status + ' route ' + path.split('/')[0],
      );
    return (await r.json()) as T;
  }
  try {
    if (action === 'seed') {
      try {
        await readFile(file);
        throw new Error('Existing fixture file: clean it up before reseeding');
      } catch (e) {
        if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw e;
      }
      const fixture: Fixture = {
        version: 'phase12-live-fixture-v1',
        createdAt: new Date().toISOString(),
        before: await snapshot(),
        actors: [],
      };
      await mkdir(resolve(root, '.data'), { recursive: true });
      for (const viewport of ['desktop', 'mobile']) {
        const email =
          'phase12.' + viewport + '.' + randomUUID() + '@example.test';
        const password = 'FrontendFixtureA1' + randomBytes(20).toString('hex');
        const name = viewport === 'desktop' ? 'Ana Teste' : 'Bruno Teste';
        const user = await json<{ id: string }>('auth/register', {
          email,
          password,
          name,
        });
        const actor: Actor = {
          id: user.id,
          email,
          password,
          name,
          accountId: '',
          messageId: '',
          conversationId: '',
        };
        fixture.actors.push(actor);
        await writeFile(file, JSON.stringify(fixture), { mode: 0o600 });
        const account = await prisma.gmailAccount.create({
          data: {
            userId: user.id,
            email: 'fixture-' + viewport + '@example.test',
            googleAccountId: 'phase12-local-' + randomUUID(),
            accessTokenEncrypted: 'SYNTHETIC_NO_PROVIDER_CREDENTIAL',
            isActive: true,
          },
        });
        const thread = await prisma.gmailThread.create({
          data: {
            gmailAccountId: account.id,
            gmailThreadId: 'fixture-thread-' + randomUUID(),
            subject: 'Revisão do planejamento',
            messageCount: 1,
            isUnread: true,
          },
        });
        const message = await prisma.gmailMessage.create({
          data: {
            gmailAccountId: account.id,
            gmailMessageId: 'fixture-message-' + randomUUID(),
            gmailThreadId: thread.id,
            subject: 'Revisão do planejamento',
            fromAddress: 'colega@example.test',
            toAddresses: [account.email],
            bodyText:
              'Mensagem sintética para validar a interface. Revisar o planejamento até sexta-feira. <img src=x onerror=alert(1)>',
            snippet: 'Revisar o planejamento até sexta-feira.',
            receivedAt: new Date(),
            isUnread: true,
            labelIds: ['INBOX'],
            requiresAction: true,
            requiresReply: true,
            actionDescription: 'Revisar planejamento',
            priority: 'HIGH',
            category: 'WORK',
          },
        });
        const login = await json<{ accessToken: string }>('auth/login', {
          email,
          password,
        });
        await json(
          'tasks',
          {
            title: 'Preparar meu primeiro planejamento',
            priority: 'HIGH',
            isPrivate: true,
            estimateMinutes: 30,
          },
          login.accessToken,
        );
        await json(
          'memories',
          {
            content: 'Prefiro revisar meus planos com calma pela manhã.',
            kind: 'PREFERENCE',
            isPrivate: true,
            importance: 0.8,
          },
          login.accessToken,
        );
        const conversation = await prisma.conversation.create({
          data: {
            userId: user.id,
            title: 'Meu contexto de teste',
            messages: {
              create: [
                {
                  role: 'USER',
                  content: 'Esta é uma conversa de teste local.',
                },
                {
                  role: 'ASSISTANT',
                  content:
                    'Histórico de teste: **organização com clareza**. <script>alert(1)</script> [fonte](https://example.test).',
                },
              ],
            },
          },
        });
        const draft = await app
          .get(GmailDraftsService)
          .create(user.id, account.id, {
            toAddress: 'destinatario@example.test',
            subject: 'Rascunho somente para revisão',
            body: 'Conteúdo sintético. Este e-mail não deve ser enviado.',
          });
        await app.get(GmailDraftsService).requestApproval(user.id, draft.id);
        await json(
          'tasks/categories',
          { name: 'Pessoal', color: '#14765d' },
          login.accessToken,
        );
        Object.assign(actor, {
          accountId: account.id,
          messageId: message.id,
          conversationId: conversation.id,
        });
        await writeFile(file, JSON.stringify(fixture), { mode: 0o600 });
      }
      if (process.platform !== 'win32') await chmod(file, 0o600);
      console.log(
        JSON.stringify({
          status: 'SEEDED',
          actors: fixture.actors.length,
          privateCredentialFile: '.data/phase12-fixture.json',
          providerCalls: 0,
        }),
      );
    } else {
      const fixture = JSON.parse(await readFile(file, 'utf8')) as Fixture;
      if (
        fixture.version !== 'phase12-live-fixture-v1' ||
        fixture.actors.length > 8
      )
        throw new Error('Unexpected fixture manifest');
      if (action === 'cleanup') {
        // Two earlier browser attempts navigated before their response body was recorded.
        // They can only be removed if they are empty, freshly created synthetic registration actors.
        const unrecorded = await prisma.user.findMany({
          where: {
            name: 'Carla Teste',
            email: { startsWith: 'phase12.' },
            createdAt: { gte: new Date(fixture.createdAt) },
            id: { notIn: fixture.actors.map((a) => a.id).filter(Boolean) },
            NOT: { email: { in: fixture.actors.map((a) => a.email) } },
          },
          select: { id: true, email: true },
          take: 3,
        });
        if (unrecorded.length > 2)
          throw new Error('Unexpected unrecorded fixture count');
        for (const actor of unrecorded) {
          if (
            !/^phase12\.(desktop|mobile)\.[\w-]+@example\.test$/.test(
              actor.email,
            )
          )
            throw new Error('Unsafe registration fixture');
          await prisma.$transaction(async (tx) => {
            await tx.$queryRaw`SELECT id FROM "User" WHERE id=${actor.id} FOR UPDATE`;
            const owned = await Promise.all([
              tx.gmailAccount.count({ where: { userId: actor.id } }),
              tx.calendarAccount.count({ where: { userId: actor.id } }),
              tx.document.count({ where: { userId: actor.id } }),
              tx.task.count({ where: { userId: actor.id } }),
              tx.conversation.count({ where: { userId: actor.id } }),
              tx.personalMemory.count({ where: { userId: actor.id } }),
              tx.automationRule.count({ where: { userId: actor.id } }),
              tx.accountDeletion.count({ where: { userId: actor.id } }),
            ]);
            if (owned.some(Boolean))
              throw new Error('Registration fixture is not empty');
            await tx.user.delete({
              where: { id: actor.id, email: actor.email, name: 'Carla Teste' },
            });
          });
        }
        await writeFile(
          resolve(root, '.data/phase12-registration-teardown.json'),
          JSON.stringify({
            count: unrecorded.length,
            emptyAccountsOnly: true,
            remoteGrants: 0,
          }) + '\n',
        );
        for (const a of fixture.actors) {
          const user = await prisma.user.findUnique({
            where: a.id ? { id: a.id } : { email: a.email },
            select: { id: true, email: true, isActive: true },
          });
          if (!user) continue;
          if (
            user.email !== a.email ||
            !/^phase12\.(desktop|mobile)\.[\w-]+@example\.test$/.test(
              user.email,
            )
          )
            throw new Error('Refusing cleanup outside exact fixture actors');
          if (!a.id) {
            a.id = user.id;
            await writeFile(file, JSON.stringify(fixture), { mode: 0o600 });
          }
          // Synthetic account has no remote credential: remove only this exact local fixture grant.
          if (a.accountId)
            await prisma.gmailAccount.deleteMany({
              where: {
                id: a.accountId,
                userId: a.id,
                googleAccountId: { startsWith: 'phase12-local-' },
              },
            });
          const existing = await prisma.accountDeletion.findFirst({
            where: { userId: a.id, status: { not: 'COMPLETED' } },
          });
          if (!existing)
            await app.get(PrivacyService).requestDeletion(a.id, {
              password: a.password,
              confirmation: 'DELETE_MY_ACCOUNT',
            });
        }
        // PURGE jobs are real filesystem operations; scope strictly to the two fixture owners.
        for (let i = 0; i < 10; i++) {
          const docs = await prisma.document.findMany({
            where: { userId: { in: fixture.actors.map((a) => a.id) } },
            select: { id: true },
          });
          if (!docs.length) break;
          await app.get(DocumentsWorker).processOne(docs.map((d) => d.id));
        }
        console.log(
          JSON.stringify({
            status: 'CLEANUP_REQUESTED',
            minimumWaitSeconds: 180,
            clockAdvanced: false,
            providerCalls: 0,
          }),
        );
      } else {
        const after = await snapshot();
        const remaining = await prisma.user.count({
          where: { id: { in: fixture.actors.map((a) => a.id) } },
        });
        const checks = {
          allSyntheticAccountsErased: remaining === 0,
          originalBusinessRowsUnchanged:
            JSON.stringify(fixture.before.tables) ===
            JSON.stringify(after.tables),
          noAdditionalGeminiReservations:
            fixture.before.gemini === after.gemini,
          noAdditionalModelObservations:
            fixture.before.observations === after.observations,
        };
        const result = {
          version: 'phase12-live-audit-v1',
          generatedAt: new Date().toISOString(),
          status: Object.values(checks).every(Boolean) ? 'PASSED' : 'FAILED',
          scope:
            'Real Next.js/NestJS/PostgreSQL/filesystem with synthetic accounts; no real Google send, Calendar mutation or Gemini invocation.',
          checks,
          fixtureUsersRemaining: remaining,
          before: fixture.before,
          after,
          phase13Started: false,
        };
        await writeFile(evidence, JSON.stringify(result, null, 2) + '\n');
        console.log(JSON.stringify({ status: result.status, checks }));
        if (result.status !== 'PASSED') process.exitCode = 1;
      }
    }
  } finally {
    await app.close();
  }
}
main().catch(() => {
  console.error(
    'Phase 12 fixture operation failed. Check local readiness and the private manifest; no secret values are logged.',
  );
  process.exitCode = 1;
});
