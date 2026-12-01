import { requestContext } from '../security/request-context';
import {
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
  Optional,
  BadRequestException,
  HttpException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpService } from '@nestjs/axios';
import { firstValueFrom } from 'rxjs';

import { PrismaService } from '../prisma/prisma.service';
import { SendMessageDto } from './dto/send-message.dto';
import { DecideApprovalDto } from './dto/decide-approval.dto';
import { GmailDraftsService } from '../gmail/gmail-drafts.service';
import { JwtService } from '@nestjs/jwt';
import type { Prisma } from '../../generated/prisma/client';
import { MemoryService } from '../memory/memory.service';
import { shortTermContext } from '../memory/memory-policy';
import { modelSafeText } from '../gmail/gmail-model-safety';
import { ProductivityCommands } from '../tasks/productivity-commands.service';
import { AutomationCommands } from '../automations/automation-commands.service';
import {
  ChatExecutions,
  type ProgressObserver,
} from './chat-executions.service';
import { readAgentStream, AgentStreamFailure } from './chat-stream';
import type { Readable } from 'node:stream';
import {
  CalendarCommands,
  type CalendarPrepared,
} from '../calendar/calendar-commands.service';

interface PendingApproval {
  interrupt_id: string;
  tool_name: string;
  arguments: Record<string, unknown>;
  message: string;
  tool_index: number;
}

interface AIChatResponse {
  conversation_id: string;
  reply: string | null;
  model: string;
  status: 'completed' | 'pending_approval';
  pending_approval: PendingApproval | null;
  orchestration?: Record<string, unknown> | null;
  structured_output?: Record<string, unknown> | null;
}

@Injectable()
export class ChatService {
  private readonly logger = new Logger(ChatService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly http: HttpService,
    private readonly config: ConfigService,
    private readonly gmailDrafts?: GmailDraftsService,
    private readonly gmailTokens?: JwtService,
    private readonly memories?: MemoryService,
    @Optional() private readonly productivity?: ProductivityCommands,
    @Optional() private readonly calendar?: CalendarCommands,
    @Optional() private readonly automations?: AutomationCommands,
    @Optional() private readonly executions?: ChatExecutions,
  ) {}

  private taskWriter(tool: string) {
    return this.productivity?.isWrite(tool)
      ? this.productivity
      : this.automations?.isWrite(tool)
        ? this.automations
        : undefined;
  }

  private async callAI(
    path: string,
    payload: Record<string, unknown>,
    context?: { userId: string; conversationId: string; approvalId?: string },
    progress?: ProgressObserver,
  ): Promise<AIChatResponse> {
    const baseUrl = this.config
      .getOrThrow<string>('AI_SERVICE_URL')
      .replace(/\/+$/, '');

    const apiKey = this.config.getOrThrow<string>(
      'AI_SERVICE_INTERNAL_API_KEY',
    );
    const turnId = this.executions?.currentId();
    if (turnId && path === '/internal/chat/')
      payload = { ...payload, request_id: turnId };

    if (context && this.gmailTokens) {
      payload = {
        ...payload,
        gmail_capability: await this.gmailTokens.signAsync(
          {
            type: 'gmail-tool-context',
            userId: context.userId,
            conversationId: context.conversationId,
            ...(requestContext.getStore()?.sessionId
              ? { sessionId: requestContext.getStore()!.sessionId }
              : {}),
            ...(context.approvalId ? { approvalId: context.approvalId } : {}),
          },
          { expiresIn: 300, algorithm: 'HS256' },
        ),
      };
    }
    if (context && path === '/internal/chat/' && this.productivity) {
      const settings = await this.productivity.tasks.settings(context.userId);
      payload = {
        ...payload,
        productivity_context: {
          now: new Date().toISOString(),
          timezone: settings.timezone,
        },
      };
    }
    if (progress && path === '/internal/chat/') {
      const streamed = await firstValueFrom(
        this.http.post<Readable>(`${baseUrl}/internal/chat/stream`, payload, {
          headers: { 'x-internal-api-key': apiKey },
          timeout: 60000,
          responseType: 'stream',
        }),
      );
      return (await readAgentStream(streamed.data, progress)) as AIChatResponse;
    }
    const response = await firstValueFrom(
      this.http.post<AIChatResponse>(`${baseUrl}${path}`, payload, {
        headers: { 'x-internal-api-key': apiKey },
        timeout: 60000,
      }),
    );

    return response.data;
  }

  private validateAIResponse(
    response: AIChatResponse,
    conversationId: string,
  ): void {
    if (
      !response ||
      response.conversation_id !== conversationId ||
      typeof response.model !== 'string' ||
      !response.model
    ) {
      throw new Error('Invalid AI response');
    }

    if (response.status === 'completed') {
      if (typeof response.reply !== 'string' || !response.reply.trim()) {
        throw new Error('Invalid completed response');
      }
      return;
    }

    if (response.status === 'pending_approval') {
      const pending = response.pending_approval;
      if (
        !pending ||
        !pending.interrupt_id ||
        !pending.tool_name ||
        !Number.isInteger(pending.tool_index) ||
        !pending.arguments ||
        typeof pending.arguments !== 'object' ||
        Array.isArray(pending.arguments)
      ) {
        throw new Error('Invalid pending approval');
      }
      return;
    }

    throw new Error('Unknown AI response status');
  }

  private approvalData(
    conversationId: string,
    pending: PendingApproval,
    operationHash?: string,
  ) {
    return {
      conversationId,
      interruptId: pending.interrupt_id,
      toolName: pending.tool_name,
      arguments: JSON.parse(
        JSON.stringify(pending.arguments),
      ) as Prisma.InputJsonValue,
      toolIndex: pending.tool_index,
      status: 'PENDING' as const,
      ...(operationHash ? { operationHash } : {}),
    };
  }
  private async gmailPreview(userId: string, pending: PendingApproval) {
    if (pending.tool_name !== 'send_gmail_reply' || !this.gmailDrafts)
      return undefined;
    const id = pending.arguments.draft_id,
      hash = pending.arguments.draft_hash;
    if (typeof id !== 'string' || typeof hash !== 'string')
      throw new ConflictException('Invalid Gmail send proposal');
    const draft = await this.gmailDrafts.get(userId, id);
    if (draft.contentHash !== hash || draft.status !== 'DRAFT')
      throw new ConflictException('Draft changed before approval');
    return {
      draftId: draft.id,
      toAddress: draft.toAddress,
      subject: draft.subject,
      body: draft.body,
      contentHash: draft.contentHash,
    };
  }

  sendMessage(userId: string, dto: SendMessageDto, observe?: ProgressObserver) {
    return this.executions
      ? this.executions.run(
          userId,
          dto,
          (request, progress) => this.performMessage(userId, request, progress),
          observe,
        )
      : this.performMessage(userId, dto, observe);
  }

  private async performMessage(
    userId: string,
    dto: SendMessageDto,
    progress?: ProgressObserver,
    recovered?: AIChatResponse,
  ) {
    let conversationId = dto.conversationId;
    let createdConversation = false;

    if (conversationId) {
      const conversation = await this.prisma.conversation.findFirst({
        where: { id: conversationId, userId },
      });
      if (!conversation) {
        throw new NotFoundException('Conversation not found');
      }
    } else {
      const conversation = await this.prisma.conversation.create({
        data: { userId, title: dto.message.slice(0, 100) },
      });
      conversationId = conversation.id;
      createdConversation = true;
    }

    const activeApproval = await this.prisma.toolApproval.findFirst({
      where: {
        conversationId,
        status: { in: ['PENDING', 'PROCESSING', 'FAILED'] },
      },
    });

    if (activeApproval) {
      throw new ConflictException(
        'This conversation has an unresolved approval',
      );
    }

    const history = await this.prisma.chatMessage.findMany({
      where: { conversationId },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 20,
    });

    const messages = shortTermContext([
      ...history.reverse().map((message) => ({
        role: message.role === 'USER' ? 'user' : 'assistant',
        content: modelSafeText(message.content),
      })),
      { role: 'user', content: modelSafeText(dto.message) },
    ]);
    const memoryContext = this.memories
      ? await this.memories.context(userId, dto.message)
      : [];

    let aiResponse: AIChatResponse;
    progress?.({ event: 'context.ready' });
    try {
      aiResponse =
        recovered ??
        (await this.callAI(
          '/internal/chat/',
          {
            conversation_id: conversationId,
            messages,
            memory_context: memoryContext,
          },
          { userId, conversationId },
          progress,
        ));
      this.validateAIResponse(aiResponse, conversationId);
    } catch (error: unknown) {
      // Never log AxiosError directly: it can contain internal credentials.
      this.logger.error(
        `AI chat request failed: ${error instanceof Error ? error.name : 'UnknownError'}`,
      );
      if (createdConversation) {
        await this.prisma.conversation.deleteMany({
          where: {
            id: conversationId,
            userId,
            messages: { none: {} },
            approvals: { none: {} },
          },
        });
      }
      throw new ServiceUnavailableException({
        message: 'AI service is temporarily unavailable',
        code:
          error instanceof AgentStreamFailure
            ? error.code
            : 'AI_SERVICE_UNAVAILABLE',
      });
    }

    let calendarProposal: CalendarPrepared | undefined;
    let taskProposal:
      Awaited<ReturnType<ProductivityCommands['prepare']>> | undefined;
    if (
      aiResponse.status === 'pending_approval' &&
      this.taskWriter(aiResponse.pending_approval!.tool_name)
    ) {
      const pending = aiResponse.pending_approval!;
      try {
        taskProposal = await this.taskWriter(pending.tool_name)!.prepare(
          userId,
          pending.tool_name,
          pending.arguments,
        );
      } catch (error) {
        if (!(
          error instanceof BadRequestException ||
          error instanceof ConflictException ||
          error instanceof NotFoundException
        ))
          throw error;
        // Release the graph interrupt without executing an invalid proposal. Productivity rejection is local, with no LLM call.
        aiResponse = await this.callAI(
          '/internal/chat/approvals',
          {
            conversation_id: conversationId,
            interrupt_id: pending.interrupt_id,
            approved: false,
          },
          { userId, conversationId },
        );
        this.validateAIResponse(aiResponse, conversationId);
        if (aiResponse.status !== 'completed')
          throw new ConflictException(
            'Invalid task proposal remains unresolved',
          );
        aiResponse.reply =
          'Não foi possível preparar essa alteração: ' +
          error.message +
          '. Nenhuma alteração foi executada. Informe os dados corretos ou o ID da tarefa.';
      }
    }
    if (
      aiResponse.status === 'pending_approval' &&
      this.calendar?.isWrite(aiResponse.pending_approval!.tool_name)
    ) {
      const pending = aiResponse.pending_approval!;
      try {
        calendarProposal = await this.calendar.prepare(
          userId,
          pending.tool_name,
          pending.arguments,
        );
      } catch (error) {
        if (!(error instanceof HttpException)) throw error;
        aiResponse = await this.callAI(
          '/internal/chat/approvals',
          {
            conversation_id: conversationId,
            interrupt_id: pending.interrupt_id,
            approved: false,
          },
          { userId, conversationId },
        );
        this.validateAIResponse(aiResponse, conversationId);
        if (aiResponse.status !== 'completed')
          throw new ConflictException(
            'Invalid Calendar proposal remains unresolved',
          );
        aiResponse.reply =
          'Não foi possível preparar a alteração no calendário: ' +
          error.message +
          '. Nenhuma alteração foi executada. Verifique os dados, a conexão e os conflitos.';
      }
    }
    if (aiResponse.status === 'pending_approval') {
      const pending = aiResponse.pending_approval!;
      const gmailPreview = await this.gmailPreview(userId, pending);
      const saved = await this.prisma.$transaction(async (tx) => {
        await this.executions?.assertActive(tx);
        const userMessage = await tx.chatMessage.create({
          data: { conversationId, role: 'USER', content: dto.message },
        });
        const approval = await tx.toolApproval.create({
          data: this.approvalData(
            conversationId,
            pending,
            taskProposal?.operationHash ?? calendarProposal?.operationHash,
          ),
        });
        if (calendarProposal)
          await this.calendar!.attach(
            tx,
            userId,
            approval.id,
            calendarProposal,
          );
        await tx.conversation.update({
          where: { id: conversationId },
          data: { updatedAt: new Date() },
        });
        const response = {
          conversationId,
          status: 'pending_approval',
          ...(aiResponse.orchestration
            ? { orchestration: aiResponse.orchestration }
            : {}),
          userMessage,
          assistantMessage: null,
          pendingApproval: {
            id: approval.id,
            toolName: pending.tool_name,
            arguments: pending.arguments,
            message: pending.message,
            status: approval.status,
            ...(gmailPreview ? { preview: gmailPreview } : {}),
            ...(taskProposal ? { preview: taskProposal.preview } : {}),
            ...(calendarProposal ? { preview: calendarProposal.preview } : {}),
          },
        };
        await this.executions?.saveResponse(tx, response);
        return response;
      });
      return saved;
    }

    const savedMessages = await this.prisma.$transaction(async (tx) => {
      await this.executions?.assertActive(tx);
      const records = await Promise.all([
        tx.chatMessage.create({
          data: { conversationId, role: 'USER', content: dto.message },
        }),
        tx.chatMessage.create({
          data: {
            conversationId,
            role: 'ASSISTANT',
            content: aiResponse.reply!,
            model: aiResponse.model,
          },
        }),
        tx.conversation.update({
          where: { id: conversationId },
          data: { updatedAt: new Date() },
        }),
      ]);
      await this.executions?.saveResponse(tx, {
        conversationId,
        status: 'completed',
        userMessage: records[0],
        assistantMessage: records[1],
        pendingApproval: null,
        memory: null,
        ...(aiResponse.orchestration
          ? { orchestration: aiResponse.orchestration }
          : {}),
        ...(aiResponse.structured_output
          ? { structuredOutput: aiResponse.structured_output }
          : {}),
      });
      return records;
    });

    // Never capture assistant/tool text or let a memory failure replay an already-completed chat.
    let memoryNotice: unknown = null;
    if (this.memories) {
      try {
        const captured = await this.memories.capture(
          userId,
          dto.message,
          conversationId,
        );
        if (captured)
          memoryNotice = {
            id: captured.memory.id,
            status: captured.memory.status,
            deduplicated: captured.deduplicated,
          };
      } catch {
        this.logger.warn('Memory capture failed; chat preserved');
      }
    }

    return {
      conversationId,
      status: 'completed',
      userMessage: savedMessages[0],
      assistantMessage: savedMessages[1],
      pendingApproval: null,
      memory: memoryNotice,
      ...(aiResponse.orchestration
        ? { orchestration: aiResponse.orchestration }
        : {}),
      ...(aiResponse.structured_output
        ? { structuredOutput: aiResponse.structured_output }
        : {}),
    };
  }

  getExecution(userId: string, id: string) {
    if (!this.executions)
      throw new ConflictException('Execution persistence unavailable');
    return this.executions.get(userId, id);
  }
  getExecutionByRequest(userId: string, requestId: string) {
    if (!this.executions)
      throw new ConflictException('Execution persistence unavailable');
    return this.executions.byRequest(userId, requestId);
  }

  recoverExecution(userId: string, id: string) {
    if (!this.executions)
      throw new ConflictException('Execution persistence unavailable');
    return this.executions.recover(userId, id, async (row) => {
      const recovered = await this.callAI(
        '/internal/chat/recover-turn',
        { conversation_id: row.conversationId, request_id: row.id },
        { userId, conversationId: row.conversationId! },
      ).catch(() => {
        throw new ServiceUnavailableException(
          'Checkpoint recovery unavailable; no model or tool was replayed',
        );
      });
      this.validateAIResponse(recovered, row.conversationId!);
      return this.performMessage(
        userId,
        { conversationId: row.conversationId!, message: row.inputText! },
        undefined,
        recovered,
      );
    });
  }

  abandonExecution(userId: string, id: string) {
    if (!this.executions)
      throw new ConflictException('Execution persistence unavailable');
    return this.executions.abandon(userId, id, (row) =>
      this.callAI(
        '/internal/chat/abandon-turn',
        { conversation_id: row.conversationId, request_id: row.id },
        { userId, conversationId: row.conversationId! },
      ).catch(() => {
        throw new ServiceUnavailableException(
          'Checkpoint closure unconfirmed; inspect execution before retry',
        );
      }),
    );
  }

  async decideApproval(
    userId: string,
    approvalId: string,
    dto: DecideApprovalDto,
  ) {
    const approval = await this.prisma.toolApproval.findFirst({
      where: { id: approvalId, conversation: { userId } },
    });
    if (!approval) {
      throw new NotFoundException('Approval not found');
    }

    const claimed = await this.prisma.toolApproval.updateMany({
      where: { id: approvalId, status: 'PENDING' },
      data: { status: 'PROCESSING', decisionApproved: dto.approved },
    });
    if (claimed.count !== 1) {
      throw new ConflictException('Approval is not pending');
    }

    if (
      approval.interruptId.startsWith('gmail-local:') &&
      approval.toolName === 'send_gmail_reply'
    ) {
      return this.gmailDrafts!.decideLocal(userId, approval.id, dto.approved);
    }
    if (approval.interruptId.startsWith('calendar-local:') && this.calendar)
      return this.calendar.decideLocal(userId, approval.id, dto.approved, true);

    let aiResponse: AIChatResponse;
    try {
      aiResponse = await this.callAI(
        '/internal/chat/approvals',
        {
          conversation_id: approval.conversationId,
          interrupt_id: approval.interruptId,
          approved: dto.approved,
        },
        { userId, conversationId: approval.conversationId, approvalId },
      );
      this.validateAIResponse(aiResponse, approval.conversationId);
    } catch (error: unknown) {
      this.logger.error(
        `Approval processing failed: ${error instanceof Error ? error.name : 'UnknownError'}`,
      );
      // Do not automatically replay a decision: the tool may have executed.
      await this.prisma.toolApproval.updateMany({
        where: { id: approvalId, status: 'PROCESSING' },
        data: { status: 'FAILED' },
      });
      throw new ServiceUnavailableException(
        'Approval processing failed; reconciliation required',
      );
    }

    const nextTaskProposal =
      aiResponse.status === 'pending_approval' &&
      this.taskWriter(aiResponse.pending_approval!.tool_name)
        ? await this.taskWriter(
            aiResponse.pending_approval!.tool_name,
          )!.prepare(
            userId,
            aiResponse.pending_approval!.tool_name,
            aiResponse.pending_approval!.arguments,
          )
        : undefined;
    const nextCalendarProposal =
      aiResponse.status === 'pending_approval' &&
      this.calendar?.isWrite(aiResponse.pending_approval!.tool_name)
        ? await this.calendar.prepare(
            userId,
            aiResponse.pending_approval!.tool_name,
            aiResponse.pending_approval!.arguments,
          )
        : undefined;
    const saved = await this.prisma.$transaction(async (tx) => {
      const decided = await tx.toolApproval.update({
        where: { id: approvalId },
        data: {
          status: dto.approved ? 'APPROVED' : 'REJECTED',
          decidedAt: new Date(),
          decisionApproved: dto.approved,
        },
      });
      if (!dto.approved && this.calendar?.isWrite(approval.toolName))
        await tx.calendarMutation.updateMany({
          where: { approvalId, userId, status: 'PENDING' },
          data: { status: 'CANCELLED' },
        });

      let assistantMessage: Awaited<
        ReturnType<typeof tx.chatMessage.create>
      > | null = null;
      let nextApproval: Awaited<
        ReturnType<typeof tx.toolApproval.create>
      > | null = null;

      if (aiResponse.status === 'completed') {
        assistantMessage = await tx.chatMessage.create({
          data: {
            conversationId: approval.conversationId,
            role: 'ASSISTANT',
            content: aiResponse.reply!,
            model: aiResponse.model,
          },
        });
      } else {
        const pending = aiResponse.pending_approval!;
        nextApproval = await tx.toolApproval.create({
          data: this.approvalData(
            approval.conversationId,
            pending,
            nextTaskProposal?.operationHash ??
              nextCalendarProposal?.operationHash,
          ),
        });
        if (nextCalendarProposal)
          await this.calendar!.attach(
            tx,
            userId,
            nextApproval.id,
            nextCalendarProposal,
          );
      }

      await tx.conversation.update({
        where: { id: approval.conversationId },
        data: { updatedAt: new Date() },
      });
      return { decided, assistantMessage, nextApproval };
    });

    return {
      conversationId: approval.conversationId,
      status: aiResponse.status,
      approval: { id: saved.decided.id, status: saved.decided.status },
      assistantMessage: saved.assistantMessage,
      pendingApproval:
        saved.nextApproval && aiResponse.pending_approval
          ? {
              id: saved.nextApproval.id,
              toolName: aiResponse.pending_approval.tool_name,
              arguments: aiResponse.pending_approval.arguments,
              message: aiResponse.pending_approval.message,
              status: saved.nextApproval.status,
              ...(nextTaskProposal
                ? { preview: nextTaskProposal.preview }
                : {}),
              ...(nextCalendarProposal
                ? { preview: nextCalendarProposal.preview }
                : {}),
            }
          : null,
    };
  }

  /**
   * Recover a failed response only when the user's approval was persisted.
   * Historical FAILED rows with decisionApproved=null require manual review.
   */

  async recoverApproval(userId: string, approvalId: string) {
    const approval = await this.prisma.toolApproval.findFirst({
      where: {
        id: approvalId,
        status: 'FAILED',
        decisionApproved: true,
        conversation: { userId },
      },
    });

    if (!approval) {
      throw new ConflictException(
        'No failed approval with a recorded positive decision was found',
      );
    }

    const claimed = await this.prisma.toolApproval.updateMany({
      where: {
        id: approvalId,
        status: 'FAILED',
        decisionApproved: true,
      },
      data: { status: 'PROCESSING' },
    });

    if (claimed.count !== 1) {
      throw new ConflictException('Approval is already being recovered');
    }

    try {
      const aiResponse = await this.callAI(
        '/internal/chat/recover',
        {
          conversation_id: approval.conversationId,
          interrupt_id: approval.interruptId,
          tool_name: approval.toolName,
          tool_index: approval.toolIndex,
        },
        { userId, conversationId: approval.conversationId, approvalId },
      );

      this.validateAIResponse(aiResponse, approval.conversationId);

      if (aiResponse.status !== 'completed' || !aiResponse.reply) {
        throw new Error('Recovery did not complete');
      }

      const saved = await this.prisma.$transaction(async (tx) => {
        const updated = await tx.toolApproval.updateMany({
          where: {
            id: approvalId,
            status: 'PROCESSING',
            decisionApproved: true,
          },
          data: {
            status: 'APPROVED',
            decidedAt: new Date(),
          },
        });

        if (updated.count !== 1) {
          throw new ConflictException('Approval state changed during recovery');
        }

        const assistantMessage = await tx.chatMessage.create({
          data: {
            conversationId: approval.conversationId,
            role: 'ASSISTANT',
            content: aiResponse.reply!,
            model: aiResponse.model,
          },
        });

        const updatedApproval = await tx.toolApproval.findUniqueOrThrow({
          where: { id: approvalId },
        });

        await tx.conversation.update({
          where: { id: approval.conversationId },
          data: { updatedAt: new Date() },
        });

        return { assistantMessage, updatedApproval };
      });

      return {
        conversationId: approval.conversationId,
        status: 'completed',
        approval: {
          id: saved.updatedApproval.id,
          status: saved.updatedApproval.status,
        },
        assistantMessage: saved.assistantMessage,
        pendingApproval: null,
      };
    } catch (error: unknown) {
      this.logger.error(
        `Approval recovery failed: ${
          error instanceof Error ? error.name : 'UnknownError'
        }`,
      );

      try {
        await this.prisma.toolApproval.updateMany({
          where: {
            id: approvalId,
            status: 'PROCESSING',
            decisionApproved: true,
          },
          data: { status: 'FAILED' },
        });
      } catch (resetError: unknown) {
        this.logger.error(
          `Approval reconciliation failed: ${
            resetError instanceof Error ? resetError.name : 'UnknownError'
          }`,
        );
      }

      throw new ServiceUnavailableException(
        'Recovery failed; reconciliation required',
      );
    }
  }

  async listConversations(userId: string, offset = 0) {
    return this.prisma.conversation.findMany({
      where: { userId },
      take: 50,
      skip: offset,
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true,
        title: true,
        createdAt: true,
        updatedAt: true,
      },
    });
  }

  async listApprovals(userId: string, offset = 0) {
    return this.prisma.toolApproval.findMany({
      where: {
        conversation: { userId },
        status: { in: ['PENDING', 'PROCESSING', 'FAILED'] },
      },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      skip: offset,
      take: 50,
      select: {
        id: true,
        conversationId: true,
        toolName: true,
        arguments: true,
        status: true,
        createdAt: true,
        conversation: { select: { title: true } },
      },
    });
  }

  async getConversation(userId: string, conversationId: string, offset = 0) {
    const conversation = await this.prisma.conversation.findFirst({
      where: { id: conversationId, userId },
      include: {
        messages: {
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 100,
          skip: offset,
        },
        approvals: {
          take: 20,
          where: { status: { in: ['PENDING', 'PROCESSING', 'FAILED'] } },
          select: {
            id: true,
            toolName: true,
            arguments: true,
            status: true,
            createdAt: true,
          },
          orderBy: { createdAt: 'asc' },
        },
      },
    });
    if (!conversation) {
      throw new NotFoundException('Conversation not found');
    }
    conversation.messages.reverse();
    return conversation;
  }
}
