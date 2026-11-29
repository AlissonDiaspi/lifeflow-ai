import {
  Injectable,
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { TasksService, checked, cleanTitle, type Tx } from './tasks.service';
import {
  CreateSeriesDto,
  UpdateSeriesDto,
  CreateRoutineDto,
  UpdateRoutineDto,
  RecurrenceDto,
  TaskTemplateDto,
} from './tasks.dto';
import { instant, validTimezone, nextOccurrence, localDay } from './task-time';

@Injectable()
export class TaskSeriesService {
  constructor(readonly tasks: TasksService) {}
  rule(input: RecurrenceDto) {
    const dto = checked(RecurrenceDto, input),
      startsAt = instant(dto.startsAt),
      until = dto.until ? instant(dto.until) : null;
    if (until && until < startsAt)
      throw new BadRequestException('Recurrence end precedes its start');
    if (dto.frequency !== 'WEEKLY' && dto.weekdays?.length)
      throw new BadRequestException('Weekdays apply only to weekly recurrence');
    return {
      frequency: dto.frequency,
      interval: dto.interval ?? 1,
      timezone: validTimezone(dto.timezone ?? 'America/Bahia'),
      weekdays: dto.weekdays ?? [],
      startsAt,
      until,
      reminderMinutesBefore: dto.reminderMinutesBefore ?? null,
    };
  }
  private recurrence(dto: RecurrenceDto) {
    return {
      frequency: dto.frequency,
      interval: dto.interval,
      timezone: dto.timezone,
      weekdays: dto.weekdays,
      startsAt: dto.startsAt,
      until: dto.until,
      reminderMinutesBefore: dto.reminderMinutesBefore,
    };
  }
  async createIn(
    tx: Tx,
    userId: string,
    input: CreateSeriesDto,
    routineId?: string,
  ) {
    const dto = checked(CreateSeriesDto, input),
      rule = this.rule({
        ...this.recurrence(dto),
        timezone:
          dto.timezone ?? (await this.tasks.settings(userId, tx)).timezone,
      }),
      template = checked(TaskTemplateDto, dto.task);
    if ((await tx.taskSeries.count({ where: { userId } })) >= 200)
      throw new ConflictException('Recurring template limit reached (200)');
    const categoryId = await this.tasks.category(
      tx,
      userId,
      template.categoryId,
      template.categoryName,
    );
    const nextOccurrenceAt = nextOccurrence(
      rule,
      new Date(rule.startsAt.getTime() - 1),
    );
    const series = await tx.taskSeries.create({
      data: {
        userId,
        routineId,
        title: cleanTitle(template.title),
        description: template.description ?? null,
        priority: template.priority ?? 'MEDIUM',
        estimateMinutes: template.estimateMinutes ?? 30,
        isPrivate: template.isPrivate ?? false,
        categoryId,
        ...rule,
        nextOccurrenceAt,
        isActive: !!nextOccurrenceAt,
      },
    });
    await this.tasks.event(
      tx,
      userId,
      series.id,
      'SERIES_CREATED',
      [],
      routineId ? 'ROUTINE' : 'API',
    );
    return series;
  }
  create(userId: string, dto: CreateSeriesDto) {
    return this.tasks.transaction(userId, (tx) =>
      this.createIn(tx, userId, dto),
    );
  }
  list(userId: string) {
    return this.tasks.prisma.taskSeries.findMany({
      where: { userId },
      orderBy: { createdAt: 'desc' },
      take: 200,
    });
  }
  async owned(tx: Tx, userId: string, id: string) {
    const row = await tx.taskSeries.findFirst({ where: { id, userId } });
    if (!row) throw new NotFoundException('Recurring task not found');
    return row;
  }
  async updateIn(tx: Tx, userId: string, id: string, input: UpdateSeriesDto) {
    const dto = checked(UpdateSeriesDto, input),
      old = await this.owned(tx, userId, id);
    if (old.version !== dto.version)
      throw new ConflictException('Recurrence version changed');
    const template = dto.task ? checked(TaskTemplateDto, dto.task) : undefined,
      rule = dto.recurrence
        ? this.rule({
            ...dto.recurrence,
            timezone: dto.recurrence.timezone ?? old.timezone,
          })
        : undefined;
    const data = {
      ...(template
        ? {
            title: cleanTitle(template.title),
            description: template.description ?? null,
            priority: template.priority ?? 'MEDIUM',
            estimateMinutes: template.estimateMinutes ?? 30,
            isPrivate: template.isPrivate ?? false,
            categoryId: await this.tasks.category(
              tx,
              userId,
              template.categoryId,
              template.categoryName,
            ),
          }
        : {}),
      ...(rule
        ? { ...rule, nextOccurrenceAt: nextOccurrence(rule, new Date()) }
        : {}),
      ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
      version: { increment: 1 },
    };
    if (dto.isActive === true && !rule)
      data['nextOccurrenceAt'] = nextOccurrence(old, new Date());
    const row = await tx.taskSeries.update({ where: { id }, data });
    await this.tasks.event(
      tx,
      userId,
      id,
      'SERIES_UPDATED',
      Object.keys(dto).filter((k) => k !== 'version'),
    );
    return row;
  }
  update(userId: string, id: string, dto: UpdateSeriesDto) {
    return this.tasks.transaction(userId, (tx) =>
      this.updateIn(tx, userId, id, dto),
    );
  }
  async deleteIn(tx: Tx, userId: string, id: string, version: number) {
    const old = await this.owned(tx, userId, id);
    if (old.version !== version)
      throw new ConflictException('Recurrence version changed');
    await tx.taskSeries.delete({ where: { id } });
    await this.tasks.event(tx, userId, id, 'SERIES_DELETED', []);
    return { id, deleted: true };
  }
  remove(userId: string, id: string, version: number) {
    return this.tasks.transaction(userId, (tx) =>
      this.deleteIn(tx, userId, id, version),
    );
  }
  async routineCreateIn(tx: Tx, userId: string, input: CreateRoutineDto) {
    const dto = checked(CreateRoutineDto, input),
      rule = this.rule({
        ...this.recurrence(dto),
        timezone:
          dto.timezone ?? (await this.tasks.settings(userId, tx)).timezone,
      });
    if ((await tx.routine.count({ where: { userId } })) >= 50)
      throw new ConflictException('Routine limit reached (50)');
    const routine = await tx.routine.create({
      data: { userId, name: cleanTitle(dto.name, 200) },
    });
    let offset = 0;
    for (const step of dto.steps) {
      const { offsetMinutes, ...task } = step;
      offset = offsetMinutes ?? offset;
      const startsAt = new Date(rule.startsAt.getTime() + offset * 60000);
      if (
        localDay(startsAt, rule.timezone) !==
        localDay(rule.startsAt, rule.timezone)
      )
        throw new BadRequestException(
          'Routine steps must start on the same local day',
        );
      await this.createIn(
        tx,
        userId,
        { ...this.recurrence(dto), startsAt: startsAt.toISOString(), task },
        routine.id,
      );
      offset += task.estimateMinutes ?? 30;
    }
    await this.tasks.event(tx, userId, routine.id, 'ROUTINE_CREATED', []);
    return tx.routine.findUniqueOrThrow({
      where: { id: routine.id },
      include: { series: true },
    });
  }
  routineCreate(userId: string, dto: CreateRoutineDto) {
    return this.tasks.transaction(userId, (tx) =>
      this.routineCreateIn(tx, userId, dto),
    );
  }
  routines(userId: string) {
    return this.tasks.prisma.routine.findMany({
      where: { userId },
      include: { series: true },
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
  }
  async routineOwned(tx: Tx, userId: string, id: string) {
    const row = await tx.routine.findFirst({ where: { id, userId } });
    if (!row) throw new NotFoundException('Routine not found');
    return row;
  }
  async routineUpdateIn(
    tx: Tx,
    userId: string,
    id: string,
    input: UpdateRoutineDto,
  ) {
    const dto = checked(UpdateRoutineDto, input),
      old = await this.routineOwned(tx, userId, id);
    if (old.version !== dto.version)
      throw new ConflictException('Routine version changed');
    const row = await tx.routine.update({
      where: { id },
      data: {
        ...(dto.name !== undefined ? { name: cleanTitle(dto.name, 200) } : {}),
        ...(dto.isActive !== undefined ? { isActive: dto.isActive } : {}),
        version: { increment: 1 },
      },
    });
    await this.tasks.event(
      tx,
      userId,
      id,
      'ROUTINE_UPDATED',
      Object.keys(dto).filter((k) => k !== 'version'),
    );
    return row;
  }
  routineUpdate(userId: string, id: string, dto: UpdateRoutineDto) {
    return this.tasks.transaction(userId, (tx) =>
      this.routineUpdateIn(tx, userId, id, dto),
    );
  }
  async routineDeleteIn(tx: Tx, userId: string, id: string, version: number) {
    const old = await this.routineOwned(tx, userId, id);
    if (old.version !== version)
      throw new ConflictException('Routine version changed');
    await tx.routine.delete({ where: { id } });
    await this.tasks.event(tx, userId, id, 'ROUTINE_DELETED', []);
    return { id, deleted: true };
  }
  routineRemove(userId: string, id: string, version: number) {
    return this.tasks.transaction(userId, (tx) =>
      this.routineDeleteIn(tx, userId, id, version),
    );
  }
}
