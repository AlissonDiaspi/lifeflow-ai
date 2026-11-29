import {
  Injectable,
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { AutomationsService, AUTOMATION_LIMITS } from './automations.service';
import { AutomationCreateDto } from './automation.dto';
import { canonical, commandHash, type Tx } from '../tasks/tasks.service';
import { json } from './automation-actions.service';
@Injectable()
export class AutomationCommands {
  constructor(readonly service: AutomationsService) {}
  isWrite(tool: string) {
    return tool === 'automation_create';
  }
  async prepare(
    userId: string,
    tool: string,
    args: Record<string, unknown>,
    tx: Tx = this.service.prisma,
  ) {
    if (!this.isWrite(tool) || Object.keys(args).length !== 1 || !args.data)
      throw new BadRequestException('Expected automation data');
    const { dto, schedule } = this.service.validate(
      args.data as AutomationCreateDto,
    );
    if (
      dto.accountId &&
      !(await tx.gmailAccount.findFirst({
        where: { id: dto.accountId, userId, isActive: true },
        select: { id: true },
      }))
    )
      throw new NotFoundException('Active Gmail account not found');
    const command = { tool, data: dto };
    return {
      command,
      operationHash: commandHash(command),
      preview: {
        action: 'CREATE_AUTOMATION',
        rule: dto,
        schedule: dto.trigger === 'SCHEDULE' ? schedule : null,
        delivery: 'IN_APP',
        taskSuggestionsRequireApproval: true,
        limits: AUTOMATION_LIMITS,
      },
    };
  }
  execute(
    userId: string,
    conversationId: string,
    approvalId: string,
    tool: string,
    args: Record<string, unknown>,
  ) {
    return this.service.tasks.transaction(userId, async (tx) => {
      await tx.$queryRaw`SELECT id FROM "ToolApproval" WHERE id=${approvalId} FOR UPDATE`;
      const approval = await tx.toolApproval.findFirst({
        where: { id: approvalId, conversationId, conversation: { userId } },
      });
      if (
        !approval ||
        approval.toolName !== tool ||
        !this.isWrite(tool) ||
        approval.decisionApproved !== true ||
        !['PROCESSING', 'APPROVED', 'FAILED'].includes(approval.status) ||
        canonical(approval.arguments) !== canonical(args)
      )
        throw new ConflictException(
          'Matching approved automation proposal required',
        );
      const old = await tx.taskCommandReceipt.findUnique({
        where: { approvalId },
      });
      if (old) return old.result;
      if (approval.status !== 'PROCESSING')
        throw new ConflictException('Proposal is not executing');
      const prepared = await this.prepare(userId, tool, args, tx);
      if (prepared.operationHash !== approval.operationHash)
        throw new ConflictException('Automation preview changed');
      const rule = await this.service.create(
        userId,
        prepared.command.data,
        new Date(),
        tx,
      );
      const result = json({
        action: 'CREATED',
        id: rule.id,
        enabled: rule.enabled,
        name: rule.name,
        nextRunAt: rule.nextRunAt,
        delivery: 'IN_APP',
        geminiCallsPerRun: 0,
      });
      await tx.taskCommandReceipt.create({
        data: {
          approvalId,
          userId,
          toolName: tool,
          argumentsHash: commandHash(args),
          result,
        },
      });
      return result;
    });
  }
}
