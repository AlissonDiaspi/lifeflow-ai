import { Injectable } from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { httpMeasurements } from './http-runtime';
@Injectable()
export class OperationsService {
  constructor(private readonly prisma: PrismaService) {}
  async snapshot() {
    const queues = await this.prisma.$queryRaw<
      { queue: string; status: string; count: bigint }[]
    >`
      SELECT 'gmail_ai' AS queue,status::text,count(*) FROM "GmailWorkJob" GROUP BY status
      UNION ALL SELECT 'documents',status::text,count(*) FROM "DocumentJob" GROUP BY status
      UNION ALL SELECT 'calendar_sync',"syncStatus"::text,count(*) FROM "CalendarCollection" GROUP BY "syncStatus"
      UNION ALL SELECT 'automations',status,count(*) FROM "AutomationRun" GROUP BY status
      UNION ALL SELECT 'chat',status,count(*) FROM "ChatExecution" GROUP BY status
      UNION ALL SELECT 'account_deletion',status,count(*) FROM "AccountDeletion" GROUP BY status`;
    const [health] = await this.prisma.$queryRaw<
      {
        expired: bigint;
        uncertain: bigint;
        failedModels: bigint;
        quota: number | null;
        oldest: Date | null;
        auditPending: bigint;
      }[]
    >`
      SELECT
        (SELECT count(*) FROM "ChatExecution" WHERE status='RUNNING' AND "deadlineAt"<NOW())+
        (SELECT count(*) FROM "GmailWorkJob" WHERE status='PROCESSING' AND "leaseExpiresAt"<NOW())+
        (SELECT count(*) FROM "DocumentJob" WHERE status='RUNNING' AND "leaseExpiresAt"<NOW())+
        (SELECT count(*) FROM "CalendarCollection" WHERE "leaseUntil"<NOW())+
        (SELECT count(*) FROM "AutomationRun" WHERE status='RUNNING' AND "leaseUntil"<NOW())+
        (SELECT count(*) FROM "AccountDeletion" WHERE status='RUNNING' AND "leaseUntil"<NOW()) AS expired,
        (SELECT count(*) FROM "SecurityAudit" WHERE status='STARTED' AND "createdAt"<NOW()-INTERVAL '2 minutes') AS "auditPending",
        (SELECT count(*) FROM "ModelObservation" WHERE status='STARTED' AND "createdAt"<NOW()-INTERVAL '90 seconds') AS uncertain,
        (SELECT count(*) FROM "ModelObservation" WHERE status IN ('FAILED','CANCELLED') AND "createdAt">NOW()-INTERVAL '1 day') AS "failedModels",
        (SELECT calls FROM "GeminiDailyUsage" WHERE scope='default' AND day=TO_CHAR(NOW() AT TIME ZONE 'America/Los_Angeles','YYYY-MM-DD')) AS quota,
        (SELECT min("createdAt") FROM "AccountDeletion" WHERE status IN ('PENDING','RUNNING')) AS oldest`;
    const circuits = await this.prisma.geminiCircuit.findMany({
      select: {
        scope: true,
        failures: true,
        openUntil: true,
        probeUntil: true,
      },
      take: 10,
    });
    const model = await this.prisma.$queryRaw<
      {
        status: string;
        calls: bigint;
        input: string | null;
        output: string | null;
      }[]
    >`
      SELECT status,count(*) AS calls,sum((metadata->>'input_tokens')::bigint)::text AS input,
      sum((metadata->>'output_tokens')::bigint)::text AS output FROM "ModelObservation" WHERE "createdAt">NOW()-INTERVAL '1 day' GROUP BY status`;
    const alerts: string[] = [];
    if (health.expired > 0n) alerts.push('EXPIRED_LEASE');
    if (health.uncertain > 0n) alerts.push('MODEL_OUTCOME_UNKNOWN');
    if (health.auditPending > 0n) alerts.push('AUDIT_OUTCOME_UNKNOWN');
    if (health.failedModels > 0n) alerts.push('RECENT_MODEL_FAILURE');
    if ((health.quota ?? 0) >= 18) alerts.push('GEMINI_BUDGET_LOW');
    if (queues.some((q) => q.status === 'FAILED' && q.count > 0n))
      alerts.push('FAILED_QUEUE_ITEMS');
    if (circuits.some((c) => c.openUntil && c.openUntil > new Date()))
      alerts.push('GEMINI_CIRCUIT_OPEN');
    if (health.oldest && Date.now() - health.oldest.getTime() > 600000)
      alerts.push('ACCOUNT_DELETION_DELAYED');
    const pool = this.prisma.databasePool;
    return {
      generatedAt: new Date().toISOString(),
      http: httpMeasurements.snapshot(),
      databasePool: pool
        ? {
            total: pool.totalCount,
            idle: pool.idleCount,
            waiting: pool.waitingCount,
            max: 10,
          }
        : null,
      queues: queues.map((q) => ({ ...q, count: Number(q.count) })),
      circuits,
      modelLast24h: model.map((m) => ({ ...m, calls: Number(m.calls) })),
      localGeminiReservations: health.quota ?? 0,
      alerts,
      costs:
        'Use the local model_report command; unspecified tariffs and missing usage stay unknown.',
      privateAiPolicy:
        'Check AI /internal/status.private_ai_allowed; never infer data handling from a rate limit or key.',
      scope:
        'Process HTTP metrics; shared PostgreSQL queue/circuit/model metadata. No prompts or account content.',
    };
  }
  async maintenance() {
    // Bounded batches. Never prune pending audit records or business receipts/checkpoints.
    const rates = await this.prisma
      .$executeRaw`DELETE FROM "HttpRateLimit" WHERE "key" IN (SELECT "key" FROM "HttpRateLimit" WHERE "expiresAt"<NOW()-INTERVAL '1 day' AND COALESCE("blockedUntil",NOW())<=NOW() LIMIT 1000)`;
    const audit = await this.prisma
      .$executeRaw`DELETE FROM "SecurityAudit" WHERE id IN (SELECT id FROM "SecurityAudit" WHERE status!='STARTED' AND "createdAt"<NOW()-INTERVAL '90 days' LIMIT 1000)`;
    const models = await this.prisma
      .$executeRaw`DELETE FROM "ModelObservation" WHERE id IN (SELECT id FROM "ModelObservation" WHERE status!='STARTED' AND "createdAt"<NOW()-INTERVAL '30 days' LIMIT 1000)`;
    const sessions = await this.prisma
      .$executeRaw`DELETE FROM "Session" WHERE id IN (SELECT id FROM "Session" WHERE "expiresAt"<NOW()-INTERVAL '30 days' LIMIT 1000)`;
    const deletions = await this.prisma
      .$executeRaw`DELETE FROM "AccountDeletion" WHERE id IN (SELECT id FROM "AccountDeletion" WHERE status='COMPLETED' AND "completedAt"<NOW()-INTERVAL '30 days' LIMIT 1000)`;
    return { rates, audit, models, sessions, deletions };
  }
  deletions() {
    return this.prisma.accountDeletion.findMany({
      where: { status: { in: ['PENDING', 'RUNNING', 'FAILED'] } },
      select: {
        id: true,
        status: true,
        attempts: true,
        availableAt: true,
        lastError: true,
        remoteRevocation: true,
      },
      take: 50,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
  }
  async retryDeletion(id: string) {
    const result = await this.prisma.accountDeletion.updateMany({
      where: { id, status: 'FAILED' },
      data: {
        status: 'PENDING',
        attempts: 0,
        lastError: null,
        availableAt: new Date(),
        leaseOwner: null,
        leaseUntil: null,
      },
    });
    return { accepted: result.count === 1 };
  }
}
