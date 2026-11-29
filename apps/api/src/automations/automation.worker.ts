import {
  Injectable,
  OnApplicationBootstrap,
  OnModuleDestroy,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { AutomationsService, AUTOMATION_LIMITS } from './automations.service';
import {
  AutomationActions,
  type ActionOutcome,
} from './automation-actions.service';
import { AutomationBudget, AutomationFailure } from './automation-time';
import { CalendarFailure } from '../calendar/calendar-provider';

@Injectable()
export class AutomationWorker
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private timer?: ReturnType<typeof setInterval>;
  private active?: Promise<unknown>;
  private stopped = false;
  private maintenanceAt = 0;
  private readonly logger = new Logger(AutomationWorker.name);
  constructor(
    readonly service: AutomationsService,
    readonly actions: AutomationActions,
    readonly config: ConfigService,
  ) {}
  onApplicationBootstrap() {
    if (this.config.get('AUTOMATION_WORKER_ENABLED', 'false') !== 'true')
      return;
    this.timer = setInterval(() => {
      void this.tick();
    }, 3000);
    this.timer.unref();
  }
  tick() {
    if (this.stopped) return Promise.resolve();
    if (!this.active)
      this.active = this.poll()
        .catch(() =>
          this.logger.warn('Automation queue unavailable; retry on next tick'),
        )
        .finally(() => {
          this.active = undefined;
        });
    return this.active;
  }
  async onModuleDestroy() {
    this.stopped = true;
    if (this.timer) clearInterval(this.timer);
    await this.active;
  }
  private async poll() {
    if (Date.now() - this.maintenanceAt > 3600000) {
      await this.service.maintenance();
      this.maintenanceAt = Date.now();
    }
    await this.service.schedule();
    await this.service.dispatch();
    await this.processOne();
  }
  async processOne(onlyRunId?: string) {
    const row = await this.service.claim(new Date(), onlyRunId);
    if (!row) return null;
    const budget = new AutomationBudget(
      row.deadlineAt!,
      AUTOMATION_LIMITS.steps,
    );
    let timer: ReturnType<typeof setTimeout> | undefined;
    let outcome: ActionOutcome | undefined,
      failure: AutomationFailure | undefined;
    try {
      outcome = await Promise.race([
        this.actions.perform(row.rule, row, budget),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(
            () => reject(new AutomationFailure('AUTOMATION_TIMEOUT', true)),
            Math.max(1, row.deadlineAt!.getTime() - Date.now()),
          );
          timer.unref();
        }),
      ]);
      budget.check();
    } catch (error) {
      failure =
        error instanceof AutomationFailure
          ? error
          : error instanceof CalendarFailure
            ? new AutomationFailure(
                error.code,
                error.retryable,
                error.retryAfterMs,
              )
            : new AutomationFailure('AUTOMATION_DEPENDENCY_ERROR', true);
    } finally {
      if (timer) clearTimeout(timer);
    }
    return this.service.tasks.transaction(row.userId, async (tx) => {
      const current = await tx.automationRun.findUnique({
        where: { id: row.id },
        include: { rule: true },
      });
      const now = new Date();
      if (
        !current ||
        current.status !== 'RUNNING' ||
        current.leaseOwner !== row.leaseOwner ||
        !current.leaseUntil ||
        current.leaseUntil <= now ||
        !current.rule.enabled
      )
        return current;
      if (!failure && now >= row.deadlineAt!)
        failure = new AutomationFailure('AUTOMATION_TIMEOUT', true);
      if (failure) {
        const retry =
          failure.retryable && row.attempts < AUTOMATION_LIMITS.attempts;
        await tx.automationAttempt.update({
          where: { runId_number: { runId: row.id, number: row.attempts } },
          data: {
            status: retry ? 'RETRY_WAIT' : 'FAILED',
            errorCode: failure.code,
            steps: budget.steps,
            finishedAt: now,
          },
        });
        const delay =
          Math.min(
            3600000,
            Math.max(failure.retryAfterMs, 30000 * 2 ** (row.attempts - 1)),
          ) + Math.floor(Math.random() * 5000);
        return tx.automationRun.update({
          where: { id: row.id },
          data: {
            status: retry ? 'RETRY_WAIT' : 'FAILED',
            lastError: failure.code,
            nextRunAt: new Date(now.getTime() + delay),
            finishedAt: retry ? null : now,
            leaseOwner: null,
            leaseUntil: null,
          },
        });
      }
      if (!outcome) throw new Error('AUTOMATION_MISSING_OUTCOME');
      await tx.automationAttempt.update({
        where: { runId_number: { runId: row.id, number: row.attempts } },
        data: { status: outcome.status, steps: budget.steps, finishedAt: now },
      });
      const waiting = outcome.status === 'WAITING_APPROVAL';
      const updated = await tx.automationRun.update({
        where: { id: row.id },
        data: {
          status: outcome.status,
          result: outcome.result,
          lastError: null,
          leaseOwner: null,
          leaseUntil: null,
          expiresAt: waiting
            ? new Date(
                now.getTime() + AUTOMATION_LIMITS.approvalDays * 86400000,
              )
            : null,
          finishedAt: waiting ? null : now,
        },
      });
      if (outcome.notify)
        await tx.automationNotice.upsert({
          where: { runId: row.id },
          create: {
            userId: row.userId,
            runId: row.id,
            kind: row.rule.action,
            payload: outcome.result,
          },
          update: {},
        });
      return updated;
    });
  }
}
