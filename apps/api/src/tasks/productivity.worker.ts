import {
  Injectable,
  OnApplicationBootstrap,
  OnModuleDestroy,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { TasksService, OPEN_TASKS } from './tasks.service';
import { nextOccurrence } from './task-time';

@Injectable()
export class ProductivityWorker
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private timer?: ReturnType<typeof setInterval>;
  private active?: Promise<unknown>;
  private readonly logger = new Logger(ProductivityWorker.name);
  constructor(
    readonly tasks: TasksService,
    private readonly config: ConfigService,
  ) {}
  onApplicationBootstrap() {
    if (this.config.get('PRODUCTIVITY_WORKER_ENABLED', 'false') !== 'true')
      return;
    this.timer = setInterval(() => {
      if (!this.active)
        this.active = this.tick()
          .catch(() =>
            this.logger.warn(
              'Productivity worker unavailable; next tick will retry',
            ),
          )
          .finally(() => {
            this.active = undefined;
          });
    }, 5000);
    this.timer.unref();
  }
  async onModuleDestroy() {
    if (this.timer) clearInterval(this.timer);
    await this.active;
  }
  async tick(now = new Date(), onlyUserId?: string) {
    const horizon = new Date(now.getTime() + 7 * 86400000);
    const users = onlyUserId
      ? [{ id: onlyUserId }]
      : await this.tasks.prisma.user.findMany({
          where: {
            isActive: true,
            OR: [
              {
                taskSeries: {
                  some: {
                    isActive: true,
                    nextOccurrenceAt: { lte: horizon },
                    OR: [{ routineId: null }, { routine: { isActive: true } }],
                  },
                },
              },
              {
                tasks: {
                  some: {
                    status: { in: OPEN_TASKS },
                    remindAt: { lte: now },
                    reminderSentAt: null,
                  },
                },
              },
            ],
          },
          select: { id: true },
          take: 20,
          orderBy: { id: 'asc' },
        });
    let generated = 0,
      notifications = 0;
    for (const user of users)
      await this.tasks.transaction(user.id, async (tx) => {
        const series = await tx.taskSeries.findMany({
          where: {
            userId: user.id,
            isActive: true,
            nextOccurrenceAt: { lte: horizon },
            OR: [{ routineId: null }, { routine: { isActive: true } }],
          },
          take: 20,
          orderBy: { nextOccurrenceAt: 'asc' },
        });
        for (const item of series) {
          let cursor = item.nextOccurrenceAt;
          if (cursor && cursor < now)
            cursor = nextOccurrence(item, new Date(now.getTime() - 1));
          for (
            let count = 0;
            cursor && cursor <= horizon && count < 20;
            count++
          ) {
            if (
              (await tx.task.count({ where: { userId: user.id } })) >= 10000
            ) {
              await tx.taskSeries.update({
                where: { id: item.id },
                data: { isActive: false },
              });
              break;
            }
            if (
              !(await tx.task.findUnique({
                where: {
                  seriesId_occurrenceAt: {
                    seriesId: item.id,
                    occurrenceAt: cursor,
                  },
                },
              }))
            ) {
              await this.tasks.createIn(
                tx,
                user.id,
                {
                  title: item.title,
                  description: item.description,
                  priority: item.priority,
                  categoryId: item.categoryId,
                  estimateMinutes: item.estimateMinutes,
                  isPrivate: item.isPrivate,
                  dueAt: cursor.toISOString(),
                  remindAt:
                    item.reminderMinutesBefore === null
                      ? null
                      : new Date(
                          cursor.getTime() - item.reminderMinutesBefore * 60000,
                        ).toISOString(),
                },
                'RECURRENCE',
                undefined,
                { seriesId: item.id, occurrenceAt: cursor },
              );
              generated++;
            }
            cursor = nextOccurrence(item, cursor);
          }
          await tx.taskSeries.update({
            where: { id: item.id },
            data: {
              nextOccurrenceAt: cursor,
              ...(!cursor ? { isActive: false } : {}),
            },
          });
        }
        const reminders = await tx.task.findMany({
          where: {
            userId: user.id,
            status: { in: OPEN_TASKS },
            remindAt: { lte: now },
            reminderSentAt: null,
          },
          take: 100,
          orderBy: { remindAt: 'asc' },
        });
        for (const task of reminders) {
          await tx.taskNotification.upsert({
            where: { dedupeKey: task.id + ':' + task.remindAt!.toISOString() },
            create: {
              userId: user.id,
              taskId: task.id,
              dedupeKey: task.id + ':' + task.remindAt!.toISOString(),
            },
            update: {},
          });
          await tx.task.update({
            where: { id: task.id },
            data: { reminderSentAt: now },
          });
          notifications++;
        }
      });
    return { generated, notifications };
  }
  notifications(userId: string, forAgent = false) {
    return this.tasks.prisma.taskNotification.findMany({
      where: { userId, ...(forAgent ? { task: { isPrivate: false } } : {}) },
      orderBy: { createdAt: 'desc' },
      take: 50,
      select: {
        id: true,
        kind: true,
        readAt: true,
        createdAt: true,
        task: { select: { id: true, title: true, dueAt: true, status: true } },
      },
    });
  }
  async read(userId: string, id: string) {
    const result = await this.tasks.prisma.taskNotification.updateMany({
      where: { id, userId, readAt: null },
      data: { readAt: new Date() },
    });
    return { updated: result.count };
  }
}
