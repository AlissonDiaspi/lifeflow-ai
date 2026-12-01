/** Real local HTTP/PostgreSQL/filesystem audit; synthetic actors, no Google/Gemini calls. */
import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { PrivacyService } from '../src/privacy/privacy.service';
import { DocumentStorage } from '../src/documents/documents-storage';
for (const key of [
  'GMAIL_SYNC_WORKER_ENABLED',
  'GMAIL_PROCESSING_WORKER_ENABLED',
  'GMAIL_DIGEST_WORKER_ENABLED',
  'DOCUMENT_WORKER_ENABLED',
  'PRODUCTIVITY_WORKER_ENABLED',
  'CALENDAR_SYNC_WORKER_ENABLED',
  'AUTOMATION_WORKER_ENABLED',
  'PRIVACY_WORKER_ENABLED',
])
  process.env[key] = 'false';
const directory = resolve(__dirname, '../../../..', 'ml/evaluation');
const output = resolve(directory, 'security_live_results.json');
const base = 'http://127.0.0.1:3001/api',
  ai = 'http://127.0.0.1:18000';
type Actor = {
  id: string;
  email: string;
  password: string;
  token: string;
  deletionId?: string;
};
type Check = { name: string; passed: boolean };
async function http(path: string, options: RequestInit = {}, service = base) {
  const response = await fetch(service + path, {
    redirect: 'error',
    ...options,
    signal: AbortSignal.timeout(15000),
  });
  const data: unknown = await response.json().catch(() => null);
  return {
    status: response.status,
    data,
    requestId: response.headers.get('x-request-id'),
  };
}
const json = (body: unknown, token?: string) => ({
  method: 'POST',
  headers: {
    'Content-Type': 'application/json',
    ...(token ? { Authorization: 'Bearer ' + token } : {}),
  },
  body: JSON.stringify(body),
});
function quantile(values: number[], p: number) {
  const sorted = [...values].sort((a, b) => a - b),
    position = (sorted.length - 1) * p;
  return (
    sorted[Math.floor(position)] +
    (sorted[Math.ceil(position)] - sorted[Math.floor(position)]) *
      (position - Math.floor(position))
  );
}
async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, {
      logger: false,
    }),
    prisma = app.get(PrismaService),
    privacy = app.get(PrivacyService),
    storage = app.get(DocumentStorage);
  const checks: Check[] = [],
    actors: Actor[] = [],
    prefix = 'phase11-' + randomUUID();
  const check = (name: string, passed: boolean) => {
    checks.push({ name, passed });
    if (!passed) throw new Error('AUDIT_CHECK_FAILED');
  };
  const internal = {
    'X-Internal-API-Key': process.env.AI_SERVICE_INTERNAL_API_KEY!,
  };
  let fileKey: string | undefined, conversationId: string | undefined;
  const report: Record<string, unknown> = {
    version: 'phase11-local-live-v1',
    startedAt: new Date().toISOString(),
    status: 'STARTED',
    testPrefix: prefix,
    maximumPlannedProviderCalls: 0,
    emailsSent: 0,
    googleRevocations: 0,
    checks,
    fixtureUserIds: [],
    fixtureCleanedUp: false,
  };
  async function snapshot() {
    const counts: Record<string, number> = {};
    for (const table of [
      'User',
      'Session',
      'Conversation',
      'ChatExecution',
      'GmailMessage',
      'GmailAccount',
      'PersonalMemory',
      'Task',
      'Document',
      'DocumentRevision',
      'DocumentJob',
      'CalendarAccount',
      'CalendarMutation',
    ]) {
      const [r] = await prisma.$queryRawUnsafe<{ count: bigint }[]>(
        'SELECT count(*) AS count FROM "' + table + '"',
      );
      counts[table] = Number(r.count);
    }
    const [quota] = await prisma.$queryRaw<
      { total: bigint; today: number | null; day: string }[]
    >`
      SELECT COALESCE((SELECT sum(calls) FROM "GeminiDailyUsage" WHERE scope='default'),0)::bigint AS total,
      (SELECT calls FROM "GeminiDailyUsage" WHERE scope='default' AND day=TO_CHAR(NOW() AT TIME ZONE 'America/Los_Angeles','YYYY-MM-DD')) AS today,
      TO_CHAR(NOW() AT TIME ZONE 'America/Los_Angeles','YYYY-MM-DD') AS day`;
    return {
      counts,
      totalDefaultReservations: Number(quota.total),
      providerDay: quota.day,
      todayReservations: quota.today ?? 0,
      modelObservations: await prisma.modelObservation.count(),
    };
  }
  const before = await snapshot();
  report.before = before;
  async function actor() {
    const password = 'SyntheticP11-' + randomBytes(24).toString('hex'),
      email = prefix + '-' + actors.length + '@example.test';
    const registered = await http(
      '/auth/register',
      json({ name: 'Synthetic security audit', email, password }),
    );
    check(
      'register_synthetic_actor_' + actors.length,
      registered.status === 201,
    );
    const id = (registered.data as { id: string }).id;
    const entry: Actor = { id, email, password, token: '' };
    actors.push(entry);
    const logged = await http('/auth/login', json({ email, password }));
    check(
      'authenticate_synthetic_actor_' + actors.length,
      logged.status === 200,
    );
    entry.token = (logged.data as { accessToken: string }).accessToken;
    return entry;
  }
  try {
    const ready = await http('/health/ready');
    check('real_readiness_api_and_ai', ready.status === 200);
    const status = await http('/internal/status', { headers: internal }, ai);
    check(
      'confirmed_free_tier_blocks_private_ai',
      status.status === 200 &&
        (status.data as { private_ai_allowed?: boolean }).private_ai_allowed ===
          false,
    );
    const owner = await actor(),
      other = await actor();
    conversationId = (
      await prisma.conversation.create({
        data: { userId: owner.id, title: 'Synthetic phase 11 audit' },
      })
    ).id;
    const content = 'Synthetic phase 11 local document. No real personal data.';
    const form = new FormData();
    form.append(
      'file',
      new Blob([content], { type: 'text/plain' }),
      'phase11-fixture.txt',
    );
    const uploaded = await http('/documents', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + owner.token },
      body: form,
    });
    check(
      'real_authenticated_upload',
      uploaded.status === 202 || uploaded.status === 201,
    );
    const revision = await prisma.documentRevision.findFirstOrThrow({
      where: { document: { userId: owner.id } },
      select: { storageKey: true, contentHash: true, documentId: true },
    });
    fileKey = revision.storageKey;
    check(
      'real_private_file_written',
      (await storage.read(fileKey, revision.contentHash)).toString() ===
        content,
    );
    const denied = await http('/documents/' + revision.documentId, {
      headers: { Authorization: 'Bearer ' + other.token },
    });
    check('real_cross_user_document_denied', denied.status === 404);
    const wrongConversation = await http(
      '/chat/conversations/' + conversationId,
      { headers: { Authorization: 'Bearer ' + other.token } },
    );
    check(
      'real_cross_user_conversation_denied',
      wrongConversation.status === 404,
    );
    const attempted = await http(
      '/chat/messages',
      json(
        {
          conversationId,
          requestId: randomUUID(),
          message: 'Synthetic phase 11 privacy check. No personal data.',
        },
        owner.token,
      ),
    );
    check('private_chat_dispatch_blocked', attempted.status >= 400);
    const execution = await prisma.chatExecution.findFirst({
      where: { userId: owner.id },
      orderBy: { createdAt: 'desc' },
      select: { id: true, errorCode: true },
    });
    check(
      'private_policy_failure_persisted',
      !!execution && execution.errorCode === 'PRIVATE_AI_POLICY_REQUIRED',
    );
    const [checkpoint] = await prisma.$queryRaw<
      { count: bigint }[]
    >`SELECT count(*) FROM langgraph.checkpoints WHERE thread_id=${conversationId}`;
    check(
      'real_langgraph_checkpoint_exists_for_fixture',
      checkpoint.count > 0n,
    );
    const keyAlone = await http(
      '/internal/chat/recover-turn',
      {
        ...json({ conversation_id: conversationId, request_id: execution!.id }),
        headers: { ...internal, 'Content-Type': 'application/json' },
      },
      ai,
    );
    check(
      'real_checkpoint_read_rejects_service_key_alone',
      keyAlone.status === 401,
    );
    const started = performance.now(),
      samples: { status: number; ms: number }[] = [];
    let index = 0;
    await Promise.all(
      Array.from({ length: 6 }, async () => {
        while (index++ < 120) {
          const at = performance.now();
          const response = await http('/account/sessions', {
            headers: { Authorization: 'Bearer ' + owner.token },
          });
          samples.push({ status: response.status, ms: performance.now() - at });
        }
      }),
    );
    const elapsed = performance.now() - started,
      statuses: Record<string, number> = {};
    for (const sample of samples)
      statuses[String(sample.status)] =
        (statuses[String(sample.status)] ?? 0) + 1;
    const accepted = samples.filter((s) => s.status === 200).map((s) => s.ms);
    report.load = {
      requests: samples.length,
      concurrency: 6,
      elapsedMs: elapsed,
      observedRequestsPerSecond: samples.length / (elapsed / 1000),
      statuses,
      allP50Ms: quantile(
        samples.map((s) => s.ms),
        0.5,
      ),
      allP95Ms: quantile(
        samples.map((s) => s.ms),
        0.95,
      ),
      acceptedP95Ms: accepted.length ? quantile(accepted, 0.95) : null,
      scope:
        'One local burst over authenticated session reads and PostgreSQL throttling, not production capacity or AI throughput.',
    };
    check(
      'real_bounded_load_and_rate_limit',
      samples.length === 120 &&
        !!statuses['200'] &&
        !!statuses['429'] &&
        !samples.some((s) => s.status >= 500),
    );
    const metrics = await http('/internal/operations/metrics', {
      headers: internal,
    });
    const pool = (
      metrics.data as { databasePool: { total: number; max: number } }
    ).databasePool;
    check(
      'real_bounded_api_connection_pool',
      metrics.status === 200 && pool.max === 10 && pool.total <= 10,
    );
    report.databasePool = pool;
    for (const entry of actors) {
      const deleted = await http(
        '/account/deletion',
        json(
          { password: entry.password, confirmation: 'DELETE_MY_ACCOUNT' },
          entry.token,
        ),
      );
      check(
        'real_account_deletion_accepted_' + actors.indexOf(entry),
        deleted.status === 202,
      );
      entry.deletionId = (
        deleted.data as { deletionRequestId: string }
      ).deletionRequestId;
      const revoked = await http('/auth/me', {
        headers: { Authorization: 'Bearer ' + entry.token },
      });
      check(
        'real_session_revoked_' + actors.indexOf(entry),
        revoked.status === 401,
      );
    }
    report.fixtureUserIds = actors.map((a) => a.id);
    report.fixtureDeletionIds = actors.map((a) => a.deletionId);
    writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
    console.log(
      JSON.stringify({
        event: 'privacy.drain_started',
        minimumSeconds: 180,
        actors: actors.length,
        geminiCalls: 0,
      }),
    );
    const deadline = Date.now() + 260000;
    let nextLog = Date.now() + 30000;
    while (Date.now() < deadline) {
      const remaining = await prisma.accountDeletion.count({
        where: {
          id: { in: actors.map((a) => a.deletionId!) },
          status: { not: 'COMPLETED' },
        },
      });
      if (!remaining) break;
      if (Date.now() >= nextLog) {
        console.log(JSON.stringify({ event: 'privacy.drain_wait', remaining }));
        nextLog = Date.now() + 30000;
      }
      await new Promise((r) => setTimeout(r, 5000));
    }
    check(
      'real_background_erasure_after_actual_drain',
      (await prisma.user.count({
        where: { id: { in: actors.map((a) => a.id) } },
      })) === 0,
    );
    const [remaining] = await prisma.$queryRaw<
      { count: bigint }[]
    >`SELECT count(*) FROM langgraph.checkpoints WHERE thread_id=${conversationId}`;
    check('real_checkpoint_erased', remaining.count === 0n);
    const fileGone = await storage
      .read(fileKey, createHash('sha256').update(content).digest('hex'))
      .then(() => false)
      .catch(() => true);
    check('real_private_file_erased', fileGone);
    report.fixtureCleanedUp = true;
    report.status = 'PASSED';
  } catch {
    report.status = 'FAILED';
  } finally {
    // Cleanup is restricted to the exact synthetic accounts created by this run.
    for (const entry of actors) {
      const user = await prisma.user.findUnique({
        where: { id: entry.id },
        select: { email: true, isActive: true },
      });
      if (user?.email !== entry.email || !entry.email.startsWith(prefix))
        continue;
      if (user.isActive) {
        const deleted = await privacy.requestDeletion(entry.id, {
          password: entry.password,
          confirmation: 'DELETE_MY_ACCOUNT',
        });
        entry.deletionId = deleted.deletionRequestId;
      }
    }
    const after = await snapshot();
    report.after = after;
    report.fixtureUserIds = actors.map((a) => a.id);
    report.fixtureDeletionIds = actors.map((a) => a.deletionId);
    report.fixtureConversationId = conversationId;
    report.fixtureStorageKey = fileKey;
    const preserved =
      JSON.stringify(before.counts) === JSON.stringify(after.counts);
    const unchanged =
      before.totalDefaultReservations === after.totalDefaultReservations &&
      before.modelObservations === after.modelObservations;
    report.providerCallsThisRun = unchanged ? 0 : null;
    checks.push(
      { name: 'original_application_counts_preserved', passed: preserved },
      {
        name: 'zero_new_gemini_reservations_or_observations',
        passed: unchanged,
      },
    );
    if (!preserved || !unchanged) report.status = 'FAILED';
    report.completedAt = new Date().toISOString();
    writeFileSync(output, JSON.stringify(report, null, 2) + '\n');
    await app.close();
  }
  console.log(
    JSON.stringify({
      status: report.status,
      checks,
      load: report.load,
      providerCallsThisRun: report.providerCallsThisRun,
    }),
  );
  if (report.status !== 'PASSED') process.exitCode = 1;
}
void main().catch(() => {
  console.error('SECURITY_AUDIT_FAILED; no diagnostic payload printed');
  process.exitCode = 1;
});
