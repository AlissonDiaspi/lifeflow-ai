import {
  Injectable,
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client';
import {
  TasksService,
  checked,
  canonical,
  commandHash,
  type Tx,
} from './tasks.service';
import { TaskSeriesService } from './task-series.service';
import {
  CreateTaskDto,
  UpdateTaskDto,
  SourceTaskDto,
  CreateRoutineDto,
  UpdateRoutineDto,
  CreateSeriesDto,
  UpdateSeriesDto,
} from './tasks.dto';

export const PRODUCTIVITY_WRITES = [
  'task_create',
  'task_update',
  'task_delete',
  'task_from_source',
  'routine_create',
  'routine_update',
  'routine_delete',
  'task_series_create',
  'task_series_update',
  'task_series_delete',
];
type Command = {
  tool: string;
  data?: unknown;
  id?: string;
  version?: number;
  source?: unknown;
  fingerprint?: string;
};
@Injectable()
export class ProductivityCommands {
  constructor(
    readonly tasks: TasksService,
    readonly series: TaskSeriesService,
  ) {}
  isWrite(tool: string) {
    return PRODUCTIVITY_WRITES.includes(tool);
  }
  private object(value: unknown): Record<string, unknown> {
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new BadRequestException('Expected productivity data object');
    return value as Record<string, unknown>;
  }
  private async taskTarget(tx: Tx, userId: string, selector: unknown) {
    if (
      typeof selector !== 'string' ||
      !selector.trim() ||
      selector.length > 300
    )
      throw new BadRequestException('Task ID or exact title required');
    const byId = await tx.task.findFirst({
      where: { id: selector, userId, isPrivate: false },
    });
    if (byId) return byId;
    const rows = await tx.task.findMany({
      where: {
        userId,
        isPrivate: false,
        title: { equals: selector, mode: 'insensitive' },
      },
      take: 2,
    });
    if (!rows.length) throw new NotFoundException('Task not found');
    if (rows.length > 1)
      throw new ConflictException('Ambiguous task title; use its ID');
    return rows[0];
  }
  private async templateTarget(
    tx: Tx,
    userId: string,
    selector: string,
    routine: boolean,
  ) {
    if (!selector.trim() || selector.length > 300)
      throw new BadRequestException('ID or exact name required');
    if (routine) {
      const byId = await tx.routine.findFirst({
        where: { id: selector, userId },
      });
      if (byId) return byId;
      const matches = await tx.routine.findMany({
        where: { userId, name: { equals: selector, mode: 'insensitive' } },
        take: 2,
      });
      if (matches.length !== 1)
        throw new ConflictException(
          'Routine name missing or ambiguous; use its ID',
        );
      return matches[0];
    }
    const byId = await tx.taskSeries.findFirst({
      where: { id: selector, userId },
    });
    if (byId) return byId;
    const matches = await tx.taskSeries.findMany({
      where: {
        userId,
        isPrivate: false,
        title: { equals: selector, mode: 'insensitive' },
      },
      take: 2,
    });
    if (matches.length !== 1)
      throw new ConflictException(
        'Recurring task title missing or ambiguous; use its ID',
      );
    return matches[0];
  }
  async prepare(
    userId: string,
    tool: string,
    args: Record<string, unknown>,
    tx: Tx = this.tasks.prisma,
  ) {
    if (!this.isWrite(tool))
      throw new BadRequestException('Unknown productivity command');
    const allowed =
      tool === 'task_create' ||
      tool === 'task_from_source' ||
      tool.endsWith('_create')
        ? ['data']
        : tool === 'task_update' || tool.endsWith('_update')
          ? ['selector', 'data']
          : ['selector'];
    if (Object.keys(args).some((k) => !allowed.includes(k)))
      throw new BadRequestException('Unexpected productivity argument');
    let command: Command = { tool };
    let preview: unknown;
    if (tool === 'task_create') {
      const data = checked(CreateTaskDto, args.data);
      command = { tool, data };
      preview = { action: 'CREATE_TASK', task: data };
    } else if (tool === 'task_from_source') {
      const data = checked(SourceTaskDto, args.data),
        prepared = await this.tasks.source(tx, userId, data);
      command = { tool, data, ...prepared };
      preview = {
        action: 'CREATE_TASK_FROM_SOURCE',
        task: prepared.task,
        source: prepared.source,
      };
    } else if (tool === 'task_update' || tool === 'task_delete') {
      const task = await this.taskTarget(tx, userId, args.selector);
      const data =
        tool === 'task_update'
          ? checked(UpdateTaskDto, {
              ...this.object(args.data),
              version: this.object(args.data).version ?? task.version,
            })
          : undefined;
      if (data && data.version !== task.version)
        throw new ConflictException('Task version changed');
      command = {
        tool,
        id: task.id,
        version: task.version,
        ...(data ? { data } : {}),
      };
      preview = {
        action: tool === 'task_update' ? 'UPDATE_TASK' : 'DELETE_TASK',
        before: {
          id: task.id,
          title: task.title,
          status: task.status,
          priority: task.priority,
          dueAt: task.dueAt?.toISOString() ?? null,
          version: task.version,
        },
        changes: data ?? null,
      };
    } else if (tool === 'routine_create' || tool === 'task_series_create') {
      const data =
        tool === 'routine_create'
          ? checked(CreateRoutineDto, args.data)
          : checked(CreateSeriesDto, args.data);
      data.timezone ??= (await this.tasks.settings(userId, tx)).timezone;
      const {
        task: unusedTask,
        steps: unusedSteps,
        name: unusedName,
        ...rule
      } = data as CreateRoutineDto & CreateSeriesDto;
      void unusedTask;
      void unusedSteps;
      void unusedName;
      this.series.rule(rule);
      command = { tool, data };
      preview = { action: tool.toUpperCase(), data };
    } else {
      if (typeof args.selector !== 'string')
        throw new BadRequestException('Routine or recurring task ID required');
      const row = await this.templateTarget(
        tx,
        userId,
        args.selector,
        tool.startsWith('routine_'),
      );
      const data = tool.endsWith('_update')
        ? tool.startsWith('routine_')
          ? checked(UpdateRoutineDto, {
              ...this.object(args.data),
              version: this.object(args.data).version ?? row.version,
            })
          : checked(UpdateSeriesDto, {
              ...this.object(args.data),
              version: this.object(args.data).version ?? row.version,
            })
        : undefined;
      if (data && data.version !== row.version)
        throw new ConflictException('Version changed');
      command = {
        tool,
        id: row.id,
        version: row.version,
        ...(data ? { data } : {}),
      };
      preview = {
        action: tool.toUpperCase(),
        id: row.id,
        version: row.version,
        before:
          'name' in row
            ? { name: row.name, isActive: row.isActive }
            : { title: row.title, isActive: row.isActive },
        changes: data ?? null,
      };
    }
    return { command, operationHash: commandHash(command), preview };
  }
  async preview(userId: string, approvalId: string) {
    const approval = await this.tasks.prisma.toolApproval.findFirst({
      where: { id: approvalId, conversation: { userId } },
    });
    if (!approval || !this.isWrite(approval.toolName))
      throw new NotFoundException('Task approval not found');
    const prepared = await this.prepare(
      userId,
      approval.toolName,
      approval.arguments as Record<string, unknown>,
    );
    return {
      id: approval.id,
      status: approval.status,
      valid: prepared.operationHash === approval.operationHash,
      preview: prepared.preview,
    };
  }
  async execute(
    userId: string,
    conversationId: string,
    approvalId: string,
    tool: string,
    args: Record<string, unknown>,
  ) {
    return this.tasks.transaction(userId, async (tx) => {
      await tx.$queryRaw`SELECT id FROM "ToolApproval" WHERE id=${approvalId} FOR UPDATE`;
      const approval = await tx.toolApproval.findFirst({
        where: { id: approvalId, conversationId, conversation: { userId } },
      });
      if (
        !approval ||
        approval.toolName !== tool ||
        approval.decisionApproved !== true ||
        !['PROCESSING', 'APPROVED', 'FAILED'].includes(approval.status) ||
        canonical(approval.arguments) !== canonical(args)
      )
        throw new ConflictException(
          'Approved matching productivity proposal required',
        );
      const receipt = await tx.taskCommandReceipt.findUnique({
        where: { approvalId },
      });
      if (receipt) return receipt.result;
      if (approval.status !== 'PROCESSING')
        throw new ConflictException('Proposal is not executing');
      const prepared = await this.prepare(userId, tool, args, tx);
      if (
        !approval.operationHash ||
        approval.operationHash !== prepared.operationHash
      )
        throw new ConflictException(
          'Task or source changed after preview; request a new proposal',
        );
      const c = prepared.command;
      let result: unknown;
      if (tool === 'task_create') {
        const row = await this.tasks.createIn(
          tx,
          userId,
          c.data as CreateTaskDto,
          'AGENT',
        );
        result = {
          id: row.task.id,
          action: 'CREATED',
          version: row.task.version,
        };
      } else if (tool === 'task_from_source') {
        const source = await this.tasks.source(
            tx,
            userId,
            c.data as SourceTaskDto,
          ),
          row = await this.tasks.createIn(
            tx,
            userId,
            source.task,
            'AGENT',
            source.source,
          );
        result = {
          id: row.task.id,
          action: row.deduplicated ? 'EXISTING' : 'CREATED',
          version: row.task.version,
        };
      } else if (tool === 'task_update') {
        const row = await this.tasks.updateIn(
          tx,
          userId,
          c.id!,
          c.data as UpdateTaskDto,
          'AGENT',
        );
        result = {
          id: row.id,
          action: 'UPDATED',
          version: row.version,
          status: row.status,
        };
      } else if (tool === 'task_delete') {
        await this.tasks.deleteIn(tx, userId, c.id!, c.version!, 'AGENT');
        result = { id: c.id, action: 'DELETED' };
      } else if (tool === 'routine_create') {
        const row = await this.series.routineCreateIn(
          tx,
          userId,
          c.data as CreateRoutineDto,
        );
        result = {
          id: row.id,
          action: 'ROUTINE_CREATED',
          version: row.version,
          steps: row.series.length,
        };
      } else if (tool === 'routine_update') {
        const row = await this.series.routineUpdateIn(
          tx,
          userId,
          c.id!,
          c.data as UpdateRoutineDto,
        );
        result = {
          id: row.id,
          action: 'ROUTINE_UPDATED',
          version: row.version,
        };
      } else if (tool === 'routine_delete') {
        await this.series.routineDeleteIn(tx, userId, c.id!, c.version!);
        result = { id: c.id, action: 'ROUTINE_DELETED' };
      } else if (tool === 'task_series_create') {
        const row = await this.series.createIn(
          tx,
          userId,
          c.data as CreateSeriesDto,
        );
        result = { id: row.id, action: 'SERIES_CREATED', version: row.version };
      } else if (tool === 'task_series_update') {
        const row = await this.series.updateIn(
          tx,
          userId,
          c.id!,
          c.data as UpdateSeriesDto,
        );
        result = { id: row.id, action: 'SERIES_UPDATED', version: row.version };
      } else {
        await this.series.deleteIn(tx, userId, c.id!, c.version!);
        result = { id: c.id, action: 'SERIES_DELETED' };
      }
      const saved = await tx.taskCommandReceipt.create({
        data: {
          approvalId,
          userId,
          toolName: tool,
          argumentsHash: prepared.operationHash,
          result: result as Prisma.InputJsonValue,
        },
      });
      return saved.result;
    });
  }
  async receipt(userId: string, approvalId: string) {
    const receipt = await this.tasks.prisma.taskCommandReceipt.findFirst({
      where: { approvalId, userId },
    });
    if (!receipt)
      throw new NotFoundException(
        'No committed task receipt found; execution has not been confirmed',
      );
    return receipt;
  }
}
