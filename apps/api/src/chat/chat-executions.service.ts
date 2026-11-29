import {
  Injectable,
  ConflictException,
  HttpException,
  NotFoundException,
} from '@nestjs/common';
import { AsyncLocalStorage } from 'node:async_hooks';
import { randomUUID } from 'node:crypto';
import { Prisma } from '../../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { commandHash, type Tx } from '../tasks/tasks.service';
import { SendMessageDto } from './dto/send-message.dto';
export type ProgressObserver = (event: Record<string, unknown>) => void;
const json = (value: unknown) =>
  JSON.parse(JSON.stringify(value)) as Prisma.InputJsonValue;
@Injectable()
export class ChatExecutions {
  private readonly scope = new AsyncLocalStorage<{
    id: string;
    key: string;
    leaseOwner: string;
  }>();
  constructor(readonly prisma: PrismaService) {}
  currentId() {
    return this.scope.getStore()?.id;
  }
  async assertActive(tx: Tx) {
    const id = this.currentId();
    const lease = this.scope.getStore()?.leaseOwner;
    if (
      id &&
      !(
        await tx.$queryRaw<
          { id: string }[]
        >`SELECT id FROM "ChatExecution" WHERE id=${id} AND "leaseOwner"=${lease!} AND status='RUNNING' AND "deadlineAt">(CURRENT_TIMESTAMP AT TIME ZONE 'UTC') FOR UPDATE`
      ).length
    )
      throw new ConflictException('Execution is no longer active');
  }
  async saveResponse(tx: Tx, response: unknown) {
    const id = this.currentId();
    if (!id) return;
    await this.assertActive(tx);
    await tx.chatExecution.update({
      where: { id },
      data: {
        response: json({
          ...(response as object),
          executionId: id,
          requestId: this.scope.getStore()!.key,
        }),
        inputText: null,
      },
    });
  }
  async run<T>(
    userId: string,
    dto: SendMessageDto,
    work: (request: SendMessageDto, progress: ProgressObserver) => Promise<T>,
    observe?: ProgressObserver,
  ): Promise<T> {
    const key = dto.requestId ?? randomUUID(),
      inputHash = commandHash({
        conversationId: dto.conversationId,
        message: dto.message,
      });
    await this.prisma.chatExecution.updateMany({
      where: { userId, status: 'RUNNING', deadlineAt: { lte: new Date() } },
      data: {
        status: 'FAILED',
        errorCode: 'EXECUTION_INTERRUPTED',
        finishedAt: new Date(),
      },
    });
    const claim = await this.prisma.$transaction(
      async (tx) => {
        const owner = await tx.$queryRaw<
          { id: string }[]
        >`SELECT id FROM "User" WHERE id=${userId} AND "isActive" FOR UPDATE`;
        if (!owner.length) throw new NotFoundException('Active user not found');
        const now = new Date();
        const existing = await tx.chatExecution.findUnique({
          where: { userId_requestKey: { userId, requestKey: key } },
        });
        if (existing) {
          if (existing.inputHash !== inputHash)
            throw new ConflictException(
              'Request ID already used for different input',
            );
          if (existing.response) return { row: existing, cached: true };
          if (existing.status === 'RUNNING')
            throw new ConflictException({
              message: 'Execution is still running',
              executionId: existing.id,
            });
          if (existing.status === 'FAILED' || !existing.response)
            throw new ConflictException({
              message:
                'Failed execution requires inspection; no automatic model replay',
              executionId: existing.id,
            });
          return { row: existing, cached: true };
        }
        if (
          (await tx.chatExecution.count({
            where: { userId, status: 'RUNNING' },
          })) >= 2
        )
          throw new ConflictException('Concurrent chat limit reached (2)');
        if (
          (await tx.chatExecution.count({
            where: {
              userId,
              createdAt: {
                gte: new Date(now.toISOString().slice(0, 10) + 'T00:00:00Z'),
              },
            },
          })) >= 100
        )
          throw new ConflictException(
            'Daily chat execution limit reached (100)',
          );
        let conversationId = dto.conversationId;
        if (conversationId) {
          if (
            !(await tx.conversation.findFirst({
              where: { id: conversationId, userId },
              select: { id: true },
            }))
          )
            throw new NotFoundException('Conversation not found');
          if (
            await tx.chatExecution.findFirst({
              where: { conversationId, status: 'RUNNING' },
              select: { id: true },
            })
          )
            throw new ConflictException('Conversation has an active execution');
        } else
          conversationId = (
            await tx.conversation.create({
              data: { userId, title: dto.message.slice(0, 100) },
            })
          ).id;
        return {
          row: await tx.chatExecution.create({
            data: {
              userId,
              conversationId,
              requestKey: key,
              inputHash,
              inputText: dto.message,
              trace: [],
              deadlineAt: new Date(now.getTime() + 90000),
            },
          }),
          cached: false,
        };
      },
      { timeout: 15000 },
    );
    const trace: Record<string, unknown>[] = [];
    let writes: Promise<unknown> = Promise.resolve();
    const progress: ProgressObserver = (event) => {
      const allowed = [
        'event',
        'execution_id',
        'route',
        'specialists',
        'tool_name',
        'tool_names',
        'status',
        'duration_ms',
        'reason',
        'tool_count',
      ];
      const safe = Object.fromEntries(
        Object.entries(event).filter(([k]) => allowed.includes(k)),
      );
      if (trace.length < 32) {
        trace.push({ ...safe, timestamp: new Date().toISOString() });
        const snapshot = json(trace);
        writes = writes
          .then(() =>
            this.prisma.chatExecution.updateMany({
              where: {
                id: claim.row.id,
                status: 'RUNNING',
                leaseOwner: claim.row.leaseOwner,
              },
              data: { trace: snapshot },
            }),
          )
          .catch(() => undefined);
      }
      try {
        observe?.({
          ...safe,
          executionId: claim.row.id,
          conversationId: claim.row.conversationId,
          requestId: key,
        });
      } catch {
        /* A disconnected observer cannot repeat or cancel business effects. */
      }
    };
    progress({
      event: claim.cached ? 'execution.replayed' : 'execution.started',
    });
    if (claim.cached) return claim.row.response as T;
    return this.scope.run(
      { id: claim.row.id, key, leaseOwner: claim.row.leaseOwner },
      async () => {
        try {
          const rawResult = await work(
            { ...dto, conversationId: claim.row.conversationId! },
            progress,
          );
          const result = {
            ...(rawResult as object),
            executionId: claim.row.id,
            requestId: key,
          } as T;
          await writes;
          const status =
            (result as { status?: string }).status === 'pending_approval'
              ? 'PENDING_APPROVAL'
              : 'COMPLETED';
          const saved = await this.prisma.chatExecution.updateMany({
            where: {
              id: claim.row.id,
              status: 'RUNNING',
              leaseOwner: claim.row.leaseOwner,
              deadlineAt: { gt: new Date() },
            },
            data: {
              status,
              response: json(result),
              trace: json(trace),
              finishedAt: new Date(),
            },
          });
          if (!saved.count)
            throw new ConflictException(
              'Execution expired; inspect conversation before retry',
            );
          return result;
        } catch (error) {
          await writes;
          const detail =
            error instanceof HttpException ? error.getResponse() : null;
          const safeCode =
            detail &&
            typeof detail === 'object' &&
            'code' in detail &&
            typeof detail.code === 'string' &&
            /^[A-Z_]{1,64}$/.test(detail.code)
              ? detail.code
              : 'EXECUTION_FAILED';
          await this.prisma.chatExecution.updateMany({
            where: {
              id: claim.row.id,
              status: 'RUNNING',
              leaseOwner: claim.row.leaseOwner,
            },
            data: {
              status: 'FAILED',
              errorCode: safeCode,
              trace: json(trace),
              finishedAt: new Date(),
            },
          });
          throw error;
        }
      },
    );
  }
  async recover<T>(
    userId: string,
    id: string,
    work: (row: {
      id: string;
      conversationId: string | null;
      inputText: string | null;
    }) => Promise<T>,
  ) {
    const row = await this.prisma.$transaction(async (tx) => {
      const owner = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM "User" WHERE id=${userId} AND "isActive" FOR UPDATE`;
      if (!owner.length) throw new NotFoundException('Active user not found');
      const found = await tx.chatExecution.findFirst({ where: { id, userId } });
      if (!found) throw new NotFoundException('Execution not found');
      if (found.status === 'RUNNING' && found.deadlineAt > new Date())
        throw new ConflictException('Execution is still active');
      if (found.response) return found;
      if (
        !found.conversationId ||
        !found.inputText ||
        found.status !== 'FAILED'
      )
        throw new ConflictException('No recoverable execution');
      if (
        await tx.chatExecution.count({
          where: {
            status: 'RUNNING',
            OR: [{ conversationId: found.conversationId }, { userId }],
          },
        })
      )
        throw new ConflictException('Another execution is active');
      return tx.chatExecution.update({
        where: { id },
        data: {
          status: 'RUNNING',
          deadlineAt: new Date(Date.now() + 90000),
          leaseOwner: randomUUID(),
          errorCode: null,
        },
      });
    });
    if (row.response) {
      await this.prisma.chatExecution.update({
        where: { id },
        data: {
          status:
            (row.response as { status?: string }).status === 'pending_approval'
              ? 'PENDING_APPROVAL'
              : 'COMPLETED',
          errorCode: null,
        },
      });
      return row.response as T;
    }
    return this.scope.run(
      { id, key: row.requestKey, leaseOwner: row.leaseOwner },
      async () => {
        try {
          const rawResult = await work(row);
          const result = {
            ...(rawResult as object),
            executionId: row.id,
            requestId: row.requestKey,
          } as T;
          const finished = await this.prisma.chatExecution.updateMany({
            where: { id, status: 'RUNNING', leaseOwner: row.leaseOwner },
            data: {
              status:
                (result as { status?: string }).status === 'pending_approval'
                  ? 'PENDING_APPROVAL'
                  : 'COMPLETED',
              response: json(result),
              inputText: null,
              finishedAt: new Date(),
              errorCode: null,
            },
          });
          if (!finished.count)
            throw new ConflictException(
              'Recovery no longer owns this execution',
            );
          return result;
        } catch (error) {
          await this.prisma.chatExecution.updateMany({
            where: { id, status: 'RUNNING', leaseOwner: row.leaseOwner },
            data: {
              status: 'FAILED',
              errorCode: 'RECOVERY_UNAVAILABLE_WITHOUT_REPLAY',
              finishedAt: new Date(),
            },
          });
          throw error;
        }
      },
    );
  }
  async abandon(
    userId: string,
    id: string,
    close: (row: {
      id: string;
      conversationId: string | null;
    }) => Promise<unknown>,
  ) {
    const row = await this.prisma.$transaction(async (tx) => {
      const owner = await tx.$queryRaw<
        { id: string }[]
      >`SELECT id FROM "User" WHERE id=${userId} AND "isActive" FOR UPDATE`;
      if (!owner.length) throw new NotFoundException('Active user not found');
      const found = await tx.chatExecution.findFirst({
        where: {
          id,
          userId,
          status: 'FAILED',
          response: { equals: Prisma.DbNull },
        },
      });
      if (!found || !found.conversationId)
        throw new ConflictException('Failed uncommitted execution required');
      if (
        await tx.chatExecution.count({
          where: { conversationId: found.conversationId, status: 'RUNNING' },
        })
      )
        throw new ConflictException('Another turn is active');
      if (
        await tx.toolApproval.count({
          where: {
            conversationId: found.conversationId,
            status: { in: ['PENDING', 'PROCESSING', 'FAILED'] },
          },
        })
      )
        throw new ConflictException(
          'Resolve the human approval before abandoning the turn',
        );
      return tx.chatExecution.update({
        where: { id },
        data: {
          status: 'RUNNING',
          deadlineAt: new Date(Date.now() + 60000),
          leaseOwner: randomUUID(),
        },
      });
    });
    try {
      await close(row);
      await this.prisma.chatExecution.updateMany({
        where: { id, status: 'RUNNING', leaseOwner: row.leaseOwner },
        data: {
          status: 'FAILED',
          errorCode: 'EXECUTION_ABANDONED',
          inputText: null,
          finishedAt: new Date(),
        },
      });
    } catch (error) {
      await this.prisma.chatExecution.updateMany({
        where: { id, status: 'RUNNING', leaseOwner: row.leaseOwner },
        data: {
          status: 'FAILED',
          errorCode: 'ABANDONMENT_UNCONFIRMED',
          finishedAt: new Date(),
        },
      });
      throw error;
    }
    return { id, status: 'ABANDONED', providerCalls: 0 };
  }
  async get(userId: string, id: string) {
    await this.prisma.chatExecution.updateMany({
      where: { id, userId, status: 'RUNNING', deadlineAt: { lte: new Date() } },
      data: {
        status: 'FAILED',
        errorCode: 'EXECUTION_INTERRUPTED',
        finishedAt: new Date(),
      },
    });
    const row = await this.prisma.chatExecution.findFirst({
      where: { id, userId },
      select: {
        id: true,
        conversationId: true,
        requestKey: true,
        status: true,
        response: true,
        trace: true,
        errorCode: true,
        createdAt: true,
        finishedAt: true,
        deadlineAt: true,
      },
    });
    if (!row) throw new NotFoundException('Execution not found');
    return row;
  }
  async byRequest(userId: string, requestKey: string) {
    const row = await this.prisma.chatExecution.findUnique({
      where: { userId_requestKey: { userId, requestKey } },
      select: { id: true },
    });
    if (!row) throw new NotFoundException('Execution not found');
    return this.get(userId, row.id);
  }
}
