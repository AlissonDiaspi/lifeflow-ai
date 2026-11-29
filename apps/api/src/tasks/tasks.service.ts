import {
  Injectable,
  BadRequestException,
  NotFoundException,
  ConflictException,
} from '@nestjs/common';
import { plainToInstance, type ClassConstructor } from 'class-transformer';
import { validateSync } from 'class-validator';
import { createHash } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import {
  CreateTaskDto,
  UpdateTaskDto,
  SourceTaskDto,
  TaskCategoryDto,
  ProductivitySettingsDto,
} from './tasks.dto';
import { validTimezone, instant, endOfDay } from './task-time';
export type Tx = Prisma.TransactionClient;
export const OPEN_TASKS = ['TODO', 'IN_PROGRESS'];
export function checked<T extends object>(
  type: ClassConstructor<T>,
  value: unknown,
): T {
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new BadRequestException('Invalid productivity arguments');
  const dto = plainToInstance(type, value);
  if (validateSync(dto, { whitelist: true, forbidNonWhitelisted: true }).length)
    throw new BadRequestException('Invalid productivity arguments');
  // ES class fields exist with undefined values. Omitted PATCH fields must not replace stored defaults.
  for (const key of Object.keys(dto))
    if (dto[key] === undefined) delete dto[key];
  return dto;
}
export function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object')
    return (
      '{' +
      Object.entries(value)
        .filter(([, v]) => v !== undefined)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([k, v]) => JSON.stringify(k) + ':' + canonical(v))
        .join(',') +
      '}'
    );
  return JSON.stringify(value) ?? 'null';
}
export const commandHash = (value: unknown) =>
  createHash('sha256').update(canonical(value)).digest('hex');
export function cleanTitle(value: string, max = 300) {
  const text = value.normalize('NFKC').trim().replace(/\s+/g, ' ');
  if (!text || text.length > max || text.includes('\0'))
    throw new BadRequestException('Invalid title');
  return text;
}
export interface SourceInfo {
  sourceKind: string;
  sourceId: string;
  sourceReference: string;
  sourceVersion: string;
  sourceKey: string;
}

@Injectable()
export class TasksService {
  constructor(readonly prisma: PrismaService) {}
  async lock(tx: Tx, userId: string) {
    const row = await tx.$queryRaw<
      { id: string }[]
    >`SELECT id FROM "User" WHERE id=${userId} AND "isActive" FOR UPDATE`;
    if (!row.length) throw new NotFoundException('User not found');
  }
  async transaction<T>(userId: string, fn: (tx: Tx) => Promise<T>) {
    return this.prisma.$transaction(
      async (tx) => {
        await this.lock(tx, userId);
        return fn(tx);
      },
      { timeout: 15000 },
    );
  }
  async event(
    tx: Tx,
    userId: string,
    taskRef: string,
    action: string,
    fields: string[],
    origin = 'API',
  ) {
    await tx.taskEvent.create({
      data: { userId, taskRef, action, changedFields: fields, origin },
    });
  }
  async capacity(tx: Tx, userId: string) {
    if ((await tx.task.count({ where: { userId } })) >= 10000)
      throw new ConflictException(
        'Task limit reached (10000); review existing tasks',
      );
  }
  async owned(tx: Tx, userId: string, id: string, forAgent = false) {
    const task = await tx.task.findFirst({
      where: { id, userId, ...(forAgent ? { isPrivate: false } : {}) },
    });
    if (!task) throw new NotFoundException('Task not found');
    return task;
  }
  async category(tx: Tx, userId: string, id?: string | null, name?: string) {
    if (id && name)
      throw new BadRequestException('Choose categoryId or categoryName');
    if (id) {
      if (!(await tx.taskCategory.findFirst({ where: { id, userId } })))
        throw new NotFoundException('Category not found');
      return id;
    }
    if (name) {
      const title = cleanTitle(name, 80),
        nameKey = title.toLocaleLowerCase('pt-BR');
      const old = await tx.taskCategory.findUnique({
        where: { userId_nameKey: { userId, nameKey } },
      });
      if (old) return old.id;
      if ((await tx.taskCategory.count({ where: { userId } })) >= 100)
        throw new ConflictException('Category limit reached');
      return (
        await tx.taskCategory.create({ data: { userId, name: title, nameKey } })
      ).id;
    }
    return null;
  }
  private async parent(
    tx: Tx,
    userId: string,
    parentId: string | null | undefined,
    id?: string,
  ) {
    let cursor = parentId,
      depth = 0;
    while (cursor) {
      if (cursor === id)
        throw new ConflictException('Subtask cycle is not allowed');
      const task = await this.owned(tx, userId, cursor);
      if (!OPEN_TASKS.includes(task.status))
        throw new ConflictException('Parent task is not open');
      if (++depth > 5)
        throw new ConflictException('Subtask depth limit is five');
      cursor = task.parentId;
    }
  }
  async createIn(
    tx: Tx,
    userId: string,
    input: CreateTaskDto,
    origin = 'API',
    source?: SourceInfo,
    series?: { seriesId: string; occurrenceAt: Date },
  ) {
    const dto = checked(CreateTaskDto, input);
    if (source) {
      const duplicate = await tx.task.findUnique({
        where: { userId_sourceKey: { userId, sourceKey: source.sourceKey } },
      });
      if (duplicate) return { task: duplicate, deduplicated: true };
    }
    await this.capacity(tx, userId);
    await this.parent(tx, userId, dto.parentId);
    const dueAt = dto.dueAt ? instant(dto.dueAt) : null,
      remindAt = dto.remindAt ? instant(dto.remindAt) : null;
    if (dueAt && remindAt && remindAt > dueAt)
      throw new BadRequestException(
        'Reminder must not be later than the deadline',
      );
    const categoryId = await this.category(
      tx,
      userId,
      dto.categoryId,
      dto.categoryName,
    );
    const status = dto.status ?? 'TODO';
    const task = await tx.task.create({
      data: {
        userId,
        title: cleanTitle(dto.title),
        description: dto.description ?? null,
        priority: dto.priority ?? 'MEDIUM',
        status,
        categoryId,
        parentId: dto.parentId ?? null,
        dueAt,
        remindAt,
        estimateMinutes: dto.estimateMinutes ?? 30,
        isPrivate:
          (dto.parentId &&
            (await this.owned(tx, userId, dto.parentId)).isPrivate) ||
          dto.isPrivate ||
          false,
        completedAt: status === 'DONE' ? new Date() : null,
        ...source,
        ...series,
      },
    });
    await this.event(tx, userId, task.id, 'CREATED', [], origin);
    return { task, deduplicated: false };
  }
  create(userId: string, dto: CreateTaskDto) {
    return this.transaction(userId, (tx) => this.createIn(tx, userId, dto));
  }
  async updateIn(
    tx: Tx,
    userId: string,
    id: string,
    input: UpdateTaskDto,
    origin = 'API',
  ) {
    const dto = checked(UpdateTaskDto, input),
      old = await this.owned(tx, userId, id);
    if (old.version !== dto.version)
      throw new ConflictException('Task version changed');
    if (dto.parentId !== undefined) {
      await this.parent(tx, userId, dto.parentId, id);
      if ((await tx.task.count({ where: { parentId: id } })) && dto.parentId)
        throw new ConflictException(
          'Reparent a subtree by moving its leaves first',
        );
    }
    if (
      dto.status &&
      ['DONE', 'CANCELLED'].includes(dto.status) &&
      (await tx.task.count({
        where: { parentId: id, status: { in: OPEN_TASKS } },
      }))
    )
      throw new ConflictException(
        'Resolve open subtasks before closing their parent',
      );
    const dueAt =
      dto.dueAt === undefined
        ? old.dueAt
        : dto.dueAt === null
          ? null
          : instant(dto.dueAt);
    const remindAt =
      dto.remindAt === undefined
        ? old.remindAt
        : dto.remindAt === null
          ? null
          : instant(dto.remindAt);
    if (dueAt && remindAt && remindAt > dueAt)
      throw new BadRequestException(
        'Reminder must not be later than the deadline',
      );
    const categoryId =
      dto.categoryId === undefined && dto.categoryName === undefined
        ? old.categoryId
        : await this.category(tx, userId, dto.categoryId, dto.categoryName);
    const parentId = dto.parentId === undefined ? old.parentId : dto.parentId;
    const privateParent = parentId
      ? (await this.owned(tx, userId, parentId)).isPrivate
      : false;
    if (privateParent && dto.isPrivate === false)
      throw new ConflictException(
        'A subtask of a private task must remain private',
      );
    const changed = Object.keys(dto).filter((k) => k !== 'version');
    const task = await tx.task.update({
      where: { id },
      data: {
        ...(dto.title !== undefined ? { title: cleanTitle(dto.title) } : {}),
        ...(dto.description !== undefined
          ? { description: dto.description }
          : {}),
        ...(dto.priority !== undefined ? { priority: dto.priority } : {}),
        ...(dto.status !== undefined
          ? {
              status: dto.status,
              completedAt:
                dto.status === 'DONE' ? (old.completedAt ?? new Date()) : null,
            }
          : {}),
        ...(dto.estimateMinutes !== undefined
          ? { estimateMinutes: dto.estimateMinutes }
          : {}),
        ...(dto.isPrivate !== undefined || privateParent
          ? { isPrivate: privateParent || dto.isPrivate }
          : {}),
        ...(dto.parentId !== undefined ? { parentId: dto.parentId } : {}),
        dueAt,
        remindAt,
        categoryId,
        ...(dto.remindAt !== undefined ? { reminderSentAt: null } : {}),
        version: { increment: 1 },
      },
    });
    if (task.isPrivate) {
      await tx.$executeRaw`WITH RECURSIVE descendants AS (SELECT id FROM "Task" WHERE "parentId"=${id} AND "userId"=${userId} UNION ALL SELECT t.id FROM "Task" t JOIN descendants d ON t."parentId"=d.id WHERE t."userId"=${userId}) UPDATE "Task" SET "isPrivate"=TRUE,version=version+1,"updatedAt"=NOW() WHERE id IN (SELECT id FROM descendants) AND NOT "isPrivate"`;
    }
    await this.event(
      tx,
      userId,
      id,
      dto.status === 'DONE' ? 'COMPLETED' : 'UPDATED',
      changed,
      origin,
    );
    return task;
  }
  update(userId: string, id: string, dto: UpdateTaskDto) {
    return this.transaction(userId, (tx) => this.updateIn(tx, userId, id, dto));
  }
  async deleteIn(
    tx: Tx,
    userId: string,
    id: string,
    version: number,
    origin = 'API',
  ) {
    const task = await this.owned(tx, userId, id);
    if (!Number.isInteger(version) || version < 1)
      throw new BadRequestException('Current task version is required');
    if (task.version !== version)
      throw new ConflictException('Task version changed');
    if (await tx.task.count({ where: { parentId: id } }))
      throw new ConflictException('Remove or detach subtasks first');
    await tx.task.delete({ where: { id } });
    await this.event(tx, userId, id, 'DELETED', [], origin);
    return { deleted: true, id };
  }
  remove(userId: string, id: string, version: number) {
    return this.transaction(userId, (tx) =>
      this.deleteIn(tx, userId, id, version),
    );
  }
  async list(
    userId: string,
    options: {
      status?: string;
      priority?: string;
      categoryId?: string;
      overdue?: boolean;
      offset?: number;
      query?: string;
      forAgent?: boolean;
    } = {},
  ) {
    const offset = options.offset ?? 0;
    if (
      [
        options.status,
        options.priority,
        options.categoryId,
        options.query,
      ].some((value) => value !== undefined && typeof value !== 'string')
    )
      throw new BadRequestException('Invalid task filter');
    if (!Number.isInteger(offset) || offset < 0 || offset > 10000)
      throw new BadRequestException('Invalid task offset');
    if (
      (options.status &&
        !['TODO', 'IN_PROGRESS', 'DONE', 'CANCELLED'].includes(
          options.status,
        )) ||
      (options.priority &&
        !['LOW', 'MEDIUM', 'HIGH', 'URGENT'].includes(options.priority))
    )
      throw new BadRequestException('Invalid task filter');
    const rows = await this.prisma.task.findMany({
      where: {
        userId,
        ...(options.forAgent ? { isPrivate: false } : {}),
        ...(options.status ? { status: options.status } : {}),
        ...(options.priority ? { priority: options.priority } : {}),
        ...(options.categoryId ? { categoryId: options.categoryId } : {}),
        ...(options.overdue
          ? { status: { in: OPEN_TASKS }, dueAt: { lt: new Date() } }
          : {}),
        ...(options.query
          ? {
              title: {
                contains: options.query.slice(0, 300),
                mode: 'insensitive',
              },
            }
          : {}),
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      skip: offset,
      take: options.forAgent ? 20 : 50,
      include: {
        category: { select: { id: true, name: true, color: true } },
        _count: { select: { children: true } },
      },
    });
    return rows.map((task) => {
      const { description, ...summary } = task;
      void description;
      return {
        ...(options.forAgent ? summary : task),
        overdue:
          OPEN_TASKS.includes(task.status) &&
          Boolean(task.dueAt && task.dueAt < new Date()),
      };
    });
  }
  async get(userId: string, id: string, forAgent = false) {
    const task = await this.owned(this.prisma, userId, id, forAgent);
    const children = await this.prisma.task.findMany({
      where: {
        userId,
        parentId: id,
        ...(forAgent ? { isPrivate: false } : {}),
      },
      select: { id: true, title: true, status: true, version: true },
      take: 100,
    });
    return {
      ...task,
      children,
      overdue:
        OPEN_TASKS.includes(task.status) &&
        Boolean(task.dueAt && task.dueAt < new Date()),
    };
  }
  async history(userId: string, taskRef?: string, offset = 0) {
    if (!Number.isInteger(offset) || offset < 0 || offset > 10000)
      throw new BadRequestException('Invalid history offset');
    return this.prisma.taskEvent.findMany({
      where: { userId, ...(taskRef ? { taskRef } : {}) },
      orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
      skip: offset,
      take: 100,
    });
  }
  categories(userId: string) {
    return this.prisma.taskCategory.findMany({
      where: { userId },
      orderBy: { name: 'asc' },
    });
  }
  categoryCreate(userId: string, input: TaskCategoryDto) {
    const dto = checked(TaskCategoryDto, input);
    return this.transaction(userId, async (tx) => {
      const id = await this.category(tx, userId, undefined, dto.name);
      if (dto.color)
        await tx.taskCategory.update({
          where: { id: id! },
          data: { color: dto.color },
        });
      return tx.taskCategory.findUniqueOrThrow({ where: { id: id! } });
    });
  }
  categoryUpdate(userId: string, id: string, input: TaskCategoryDto) {
    const dto = checked(TaskCategoryDto, input);
    return this.transaction(userId, async (tx) => {
      if (!(await tx.taskCategory.findFirst({ where: { id, userId } })))
        throw new NotFoundException('Category not found');
      const name = cleanTitle(dto.name, 80),
        nameKey = name.toLocaleLowerCase('pt-BR');
      if (
        await tx.taskCategory.findFirst({
          where: { userId, nameKey, id: { not: id } },
        })
      )
        throw new ConflictException('Category name already exists');
      return tx.taskCategory.update({
        where: { id },
        data: {
          name,
          nameKey,
          ...(dto.color !== undefined ? { color: dto.color } : {}),
        },
      });
    });
  }
  categoryDelete(userId: string, id: string) {
    return this.transaction(userId, async (tx) => {
      const result = await tx.taskCategory.deleteMany({
        where: { id, userId },
      });
      if (!result.count) throw new NotFoundException('Category not found');
      return { deleted: true };
    });
  }
  async settings(userId: string, tx: Tx = this.prisma) {
    return (
      (await tx.productivitySettings.findUnique({ where: { userId } })) ?? {
        userId,
        timezone: 'America/Bahia',
        workStart: '09:00',
        workEnd: '17:00',
        workdays: [1, 2, 3, 4, 5],
        dailyMinutes: 240,
      }
    );
  }
  configure(userId: string, input: ProductivitySettingsDto) {
    const dto = checked(ProductivitySettingsDto, input);
    return this.transaction(userId, async (tx) => {
      const values = { ...(await this.settings(userId, tx)), ...dto };
      validTimezone(values.timezone);
      if (values.workEnd <= values.workStart)
        throw new BadRequestException('Work end must be later than start');
      const minutes = (time: string) =>
        Number(time.slice(0, 2)) * 60 + Number(time.slice(3));
      if (
        values.dailyMinutes >
        minutes(values.workEnd) - minutes(values.workStart)
      )
        throw new BadRequestException(
          'Daily capacity exceeds the working window',
        );
      return tx.productivitySettings.upsert({
        where: { userId },
        create: values,
        update: dto,
      });
    });
  }
  async source(tx: Tx, userId: string, input: SourceTaskDto) {
    const dto = checked(SourceTaskDto, input),
      index = dto.index ?? 0;
    let title = dto.title,
      deadline: Date | null = null,
      reference = '',
      version = '',
      fingerprint = '',
      isPrivate = dto.isPrivate ?? false;
    if (dto.kind === 'GMAIL') {
      const message = await tx.gmailMessage.findFirst({
        where: { id: dto.id, gmailAccount: { userId, isActive: true } },
      });
      if (!message) throw new NotFoundException('Email source not found');
      const analysis = message.analysis as {
        tasks?: { title: string }[];
      } | null;
      const fresh = Boolean(
        message.contentHash &&
        message.analyzedHash === message.contentHash &&
        analysis,
      );
      if (!dto.title && !fresh)
        throw new ConflictException(
          'Email analysis is not current; provide an explicit title',
        );
      title ??=
        analysis?.tasks?.[index]?.title ??
        message.actionDescription ??
        undefined;
      deadline = fresh ? message.deadlineAt : null;
      reference = 'gmail:' + message.id;
      version = message.analysisVersion ?? message.contentHash ?? '';
      fingerprint = message.contentHash ?? message.id;
    } else if (dto.kind === 'DOCUMENT') {
      let doc = await tx.document.findFirst({
        where: { id: dto.id, userId, deletedAt: null },
      });
      const chunk = doc
        ? null
        : await tx.documentChunk.findFirst({
            where: {
              id: dto.id,
              revision: { document: { userId, deletedAt: null } },
            },
            include: { revision: { include: { document: true } } },
          });
      if (
        !doc &&
        chunk &&
        chunk.revision.version === chunk.revision.document.currentVersion
      )
        doc = chunk.revision.document;
      if (!doc) throw new NotFoundException('Document source not found');
      const rev = await tx.documentRevision.findUniqueOrThrow({
        where: {
          documentId_version: {
            documentId: doc.id,
            version: doc.currentVersion,
          },
        },
      });
      if (!['READY', 'INDEXED'].includes(rev.status))
        throw new ConflictException('Document source is not ready');
      const finding = (
        rev.analysis as {
          findings?: {
            description: string;
            reference: string;
            date?: string | null;
          }[];
        } | null
      )?.findings?.[index];
      title ??= finding?.description;
      reference =
        finding?.reference ??
        (chunk ? 'document:' + chunk.id : 'document:' + doc.id);
      if (finding?.date)
        deadline = /^\d{4}-\d{2}-\d{2}$/.test(finding.date)
          ? endOfDay(finding.date, (await this.settings(userId, tx)).timezone)
          : instant(finding.date);
      version = String(rev.version);
      fingerprint = commandHash({
        hash: rev.contentHash,
        analysis: rev.analysis,
        chunk: chunk?.contentHash,
      });
    } else if (dto.kind === 'MEMORY') {
      const memory = await tx.personalMemory.findFirst({
        where: {
          id: dto.id,
          userId,
          status: 'ACTIVE',
          OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
        },
      });
      if (!memory) throw new NotFoundException('Memory source not found');
      title ??= memory.content.slice(0, 300);
      isPrivate ||= memory.isPrivate;
      reference = 'memory:' + memory.id;
      version = String(memory.version);
      fingerprint = memory.contentHash;
    } else {
      if (
        !(await tx.conversation.findFirst({
          where: { id: dto.id, userId },
          select: { id: true },
        }))
      )
        throw new NotFoundException('Conversation source not found');
      reference = 'conversation:' + dto.id;
      version = 'explicit-user-title';
      fingerprint = commandHash(dto.title ?? '');
    }
    if (!title)
      throw new ConflictException(
        'Choose a source suggestion or provide a task title',
      );
    const task: CreateTaskDto = {
      title: cleanTitle(title),
      dueAt:
        dto.dueAt === undefined ? (deadline?.toISOString() ?? null) : dto.dueAt,
      priority: dto.priority ?? 'MEDIUM',
      isPrivate,
    };
    const source: SourceInfo = {
      sourceKind: dto.kind,
      sourceId: dto.id,
      sourceReference: reference,
      sourceVersion: version,
      sourceKey: commandHash({
        kind: dto.kind,
        id: dto.id,
        index,
        version,
        fingerprint,
      }),
    };
    return { task, source, fingerprint };
  }
  fromSource(userId: string, dto: SourceTaskDto) {
    return this.transaction(userId, async (tx) => {
      const prepared = await this.source(tx, userId, dto);
      return this.createIn(
        tx,
        userId,
        prepared.task,
        'SOURCE',
        prepared.source,
      );
    });
  }
}
