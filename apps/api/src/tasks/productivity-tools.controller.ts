import { assertCapabilitySession } from '../security/capability-session';
import {
  Controller,
  Post,
  Param,
  Headers,
  Body,
  UnauthorizedException,
  BadRequestException,
  ConflictException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { SkipThrottle } from '@nestjs/throttler';
import { JwtService } from '@nestjs/jwt';
import { IsObject } from 'class-validator';
import { secureEqual } from '../gmail/gmail-tool.controller';
import { modelSafeValue } from '../gmail/gmail-model-safety';
import { TasksService } from './tasks.service';
import { ProductivityCommands } from './productivity-commands.service';
import { ProductivityPlanner } from './productivity-planner.service';
import { ProductivityWorker } from './productivity.worker';
class ProductivityToolDto {
  @IsObject() args!: Record<string, unknown>;
}
@Controller('internal/productivity/tools')
@SkipThrottle({ auth: true })
export class ProductivityToolsController {
  constructor(
    private readonly tasks: TasksService,
    private readonly commands: ProductivityCommands,
    private readonly planner: ProductivityPlanner,
    private readonly worker: ProductivityWorker,
    private readonly config: ConfigService,
    private readonly jwt: JwtService,
  ) {}
  @Post(':tool')
  async run(
    @Param('tool') tool: string,
    @Headers('x-internal-api-key') key: string | undefined,
    @Headers('x-gmail-capability') capability: string | undefined,
    @Body() dto: ProductivityToolDto,
  ) {
    const expected = this.config.getOrThrow<string>(
      'AI_SERVICE_INTERNAL_API_KEY',
    );
    if (!key || !expected || !secureEqual(key, expected) || !capability)
      throw new UnauthorizedException();
    let context: {
      type?: string;
      userId: string;
      conversationId: string;
      approvalId?: string;
    };
    try {
      context = await this.jwt.verifyAsync(capability, {
        algorithms: ['HS256'],
      });
    } catch {
      throw new UnauthorizedException();
    }
    if (
      context.type !== 'gmail-tool-context' ||
      typeof context.userId !== 'string' ||
      typeof context.conversationId !== 'string' ||
      !(await this.tasks.prisma.conversation.findFirst({
        where: {
          id: context.conversationId,
          userId: context.userId,
          user: { isActive: true },
        },
        select: { id: true },
      }))
    )
      throw new UnauthorizedException();
    await assertCapabilitySession(this.tasks.prisma, context);
    let result: unknown;
    if (this.commands.isWrite(tool)) {
      if (typeof context.approvalId !== 'string')
        throw new ConflictException('Explicit task approval required');
      result = await this.commands.execute(
        context.userId,
        context.conversationId,
        context.approvalId,
        tool,
        dto.args,
      );
    } else if (tool === 'task_list') {
      if (
        Object.keys(dto.args).some(
          (k) => !['status', 'priority', 'query', 'overdue'].includes(k),
        ) ||
        Object.values(dto.args).some(
          (v) => typeof v !== 'string' && typeof v !== 'boolean',
        )
      )
        throw new BadRequestException('Invalid task list arguments');
      const rows = await this.tasks.list(context.userId, {
        ...dto.args,
        forAgent: true,
      });
      result = rows.map((t) => ({
        id: t.id,
        title: t.title,
        priority: t.priority,
        status: t.status,
        dueAt: t.dueAt,
        version: t.version,
        parentId: t.parentId,
        overdue: t.overdue,
        category: t.category,
      }));
    } else if (tool === 'task_plan') {
      if (
        Object.keys(dto.args).some((k) => !['period', 'start'].includes(k)) ||
        Object.values(dto.args).some((v) => typeof v !== 'string')
      )
        throw new BadRequestException('Invalid planning arguments');
      result = await this.planner.plan(
        context.userId,
        dto.args.period as string | undefined,
        dto.args.start as string | undefined,
        true,
      );
    } else if (tool === 'routine_list' || tool === 'task_series_list') {
      if (Object.keys(dto.args).length)
        throw new BadRequestException('No arguments expected');
      result =
        tool === 'routine_list'
          ? await this.tasks.prisma.routine.findMany({
              where: {
                userId: context.userId,
                series: { none: { isPrivate: true } },
              },
              take: 20,
              orderBy: { createdAt: 'desc' },
              select: {
                id: true,
                name: true,
                version: true,
                isActive: true,
                series: {
                  select: {
                    id: true,
                    title: true,
                    frequency: true,
                    timezone: true,
                    isActive: true,
                  },
                },
              },
            })
          : await this.tasks.prisma.taskSeries.findMany({
              where: { userId: context.userId, isPrivate: false },
              take: 20,
              orderBy: { createdAt: 'desc' },
              select: {
                id: true,
                title: true,
                version: true,
                isActive: true,
                frequency: true,
                timezone: true,
                nextOccurrenceAt: true,
                routineId: true,
              },
            });
    } else if (tool === 'task_notifications') {
      if (Object.keys(dto.args).length)
        throw new BadRequestException('No arguments expected');
      result = await this.worker.notifications(context.userId, true);
    } else throw new BadRequestException('Unknown productivity tool');
    return modelSafeValue(result);
  }
}
