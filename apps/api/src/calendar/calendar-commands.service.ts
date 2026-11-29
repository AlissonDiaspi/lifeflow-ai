import {
  Injectable,
  BadRequestException,
  ConflictException,
  NotFoundException,
} from '@nestjs/common';
import { randomUUID, createHash } from 'node:crypto';
import { Prisma, type CalendarMutation } from '../../generated/prisma/client';
import { CalendarQuery } from './calendar-query.service';
import {
  CalendarFailure,
  calendarFailure,
  type GoogleEvent,
} from './calendar-provider';
import {
  CalendarCreateDto,
  CalendarUpdateDto,
  CalendarDeleteDto,
  CalendarSourceDto,
  CalendarPatchDto,
} from './calendar.dto';
import { eventBody, eventWindow } from './calendar-time';
import { instant } from '../tasks/task-time';
import {
  checked,
  canonical,
  commandHash,
  type Tx,
} from '../tasks/tasks.service';
export const CALENDAR_WRITES = [
  'calendar_create',
  'calendar_update',
  'calendar_delete',
  'calendar_from_task',
  'calendar_from_gmail',
];
type Source = { kind: 'TASK' | 'GMAIL'; id: string; fingerprint: string };
export interface CalendarPrepared {
  command: {
    calendarId: string;
    kind: string;
    eventId: string | null;
    payload: GoogleEvent;
    expectedEtag: string | null;
    accountVersion: number;
    source: Source | null;
    allowConflict: boolean;
    scope: string;
  };
  operationHash: string;
  preview: Record<string, unknown>;
}
@Injectable()
export class CalendarCommands {
  constructor(readonly query: CalendarQuery) {}
  isWrite(name: string) {
    return CALENDAR_WRITES.includes(name);
  }
  private async source(
    userId: string,
    kind: 'TASK' | 'GMAIL',
    dto: CalendarSourceDto,
  ) {
    if (kind === 'TASK') {
      const task = await this.query.prisma.task.findFirst({
        where: {
          id: dto.sourceId,
          userId,
          status: { in: ['TODO', 'IN_PROGRESS'] },
        },
      });
      if (!task) throw new NotFoundException('Open task source not found');
      if (
        await this.query.prisma.task.count({
          where: { parentId: task.id, status: { in: ['TODO', 'IN_PROGRESS'] } },
        })
      )
        throw new ConflictException(
          'Schedule individual open subtasks before their parent',
        );
      return {
        title: dto.title ?? task.title,
        minutes: task.estimateMinutes,
        source: {
          kind,
          id: task.id,
          fingerprint: commandHash({
            version: task.version,
            status: task.status,
          }),
        } as Source,
      };
    }
    const message = await this.query.prisma.gmailMessage.findFirst({
      where: { id: dto.sourceId, gmailAccount: { userId, isActive: true } },
    });
    if (!message) throw new NotFoundException('Gmail source not found');
    const analysis = message.analysis as {
      appointments?: { title: string }[];
    } | null;
    if (
      !dto.title &&
      (!message.contentHash || message.analyzedHash !== message.contentHash)
    )
      throw new ConflictException(
        'Gmail analysis is stale; provide an explicit title',
      );
    const title = dto.title ?? analysis?.appointments?.[dto.index ?? 0]?.title;
    if (!title)
      throw new BadRequestException(
        'Choose an extracted appointment or provide a title',
      );
    return {
      title,
      minutes: 30,
      source: {
        kind,
        id: message.id,
        fingerprint: commandHash({
          hash: message.contentHash,
          analysis: message.analysis,
          analyzedHash: message.analyzedHash,
        }),
      } as Source,
    };
  }
  private async validSource(userId: string, source: Source | null) {
    if (!source) return;
    const fresh = await this.source(userId, source.kind, {
      calendarId: randomUUID(),
      sourceId: source.id,
      start: new Date().toISOString(),
      title: 'version check',
    });
    if (fresh.source.fingerprint !== source.fingerprint)
      throw new ConflictException('Task or Gmail source changed after preview');
  }
  private noGuests(event: GoogleEvent) {
    if (
      event.attendees?.length ||
      event.organizer?.self === false ||
      (event.eventType && event.eventType !== 'default')
    )
      throw new ConflictException(
        'Only personal default events without guests can be modified; external notification authorization is required for meetings',
      );
  }
  async prepare(
    userId: string,
    tool: string,
    args: Record<string, unknown>,
  ): Promise<CalendarPrepared> {
    if (
      !this.isWrite(tool) ||
      Object.keys(args).length !== 1 ||
      !Object.hasOwn(args, 'data')
    )
      throw new BadRequestException('Expected one Calendar data object');
    let calendarId: string,
      payload: GoogleEvent = {},
      eventId: string | null = null,
      expectedEtag: string | null = null,
      kind = 'CREATE',
      source: Source | null = null,
      allowConflict = false,
      scope = 'EVENT',
      before: unknown = null;
    if (tool === 'calendar_create') {
      const dto = checked(CalendarCreateDto, args.data);
      calendarId = dto.calendarId;
      const cal = await this.query.owned(userId, calendarId, true);
      payload = eventBody(dto.event, cal.timezone);
      allowConflict = dto.allowConflict ?? false;
    } else if (
      tool === 'calendar_from_task' ||
      tool === 'calendar_from_gmail'
    ) {
      const dto = checked(CalendarSourceDto, args.data);
      calendarId = dto.calendarId;
      const cal = await this.query.owned(userId, calendarId, true),
        prepared = await this.source(
          userId,
          tool === 'calendar_from_task' ? 'TASK' : 'GMAIL',
          dto,
        );
      source = prepared.source;
      payload = eventBody(
        {
          title: prepared.title,
          start: dto.start,
          end:
            dto.end ??
            new Date(
              instant(dto.start).getTime() + prepared.minutes * 60000,
            ).toISOString(),
          timezone: dto.timezone,
        },
        cal.timezone,
      );
      allowConflict = dto.allowConflict ?? false;
    } else {
      const dto =
        tool === 'calendar_update'
          ? checked(CalendarUpdateDto, args.data)
          : checked(CalendarDeleteDto, args.data);
      calendarId = dto.calendarId;
      const cal = await this.query.owned(userId, calendarId, true);
      let old = await this.query.provider.get(
        userId,
        cal.accountId,
        cal.providerCalendarId,
        dto.eventId,
      );
      scope = dto.scope ?? (old.recurringEventId ? 'INSTANCE' : 'EVENT');
      if (scope === 'SERIES' && old.recurringEventId)
        old = await this.query.provider.get(
          userId,
          cal.accountId,
          cal.providerCalendarId,
          old.recurringEventId,
        );
      if (old.recurrence?.length && scope !== 'SERIES')
        throw new BadRequestException(
          'Explicit SERIES scope required for the recurring master',
        );
      if (scope === 'INSTANCE' && !old.recurringEventId)
        throw new BadRequestException('Selected event is not an instance');
      if (scope === 'SERIES' && !old.recurrence?.length)
        throw new BadRequestException(
          'Selected event is not a recurring series',
        );
      if (old.status === 'cancelled' || !old.id || !old.etag)
        throw new ConflictException('Calendar event is missing or cancelled');
      this.noGuests(old);
      eventId = old.id;
      expectedEtag = old.etag;
      before = this.query.view(old, calendarId);
      kind = tool === 'calendar_update' ? 'UPDATE' : 'DELETE';
      if (tool === 'calendar_update') {
        const dtoUpdate = dto as CalendarUpdateDto,
          changes = checked(CalendarPatchDto, dtoUpdate.changes);
        if (!Object.keys(changes).length)
          throw new BadRequestException('Provide at least one event change');
        if (scope === 'INSTANCE' && changes.recurrence !== undefined)
          throw new BadRequestException(
            'Edit recurrence only with SERIES scope',
          );
        const merged = eventBody(
          {
            title: changes.title ?? old.summary ?? '(sem título)',
            description:
              changes.description === undefined
                ? old.description
                : changes.description,
            location:
              changes.location === undefined ? old.location : changes.location,
            start:
              changes.start ?? old.start?.dateTime ?? old.start?.date ?? '',
            end: changes.end ?? old.end?.dateTime ?? old.end?.date ?? '',
            timezone: changes.timezone ?? old.start?.timeZone ?? cal.timezone,
            allDay: changes.allDay ?? !!old.start?.date,
            transparency: changes.transparency ?? old.transparency ?? 'opaque',
            ...(changes.recurrence !== undefined
              ? { recurrence: changes.recurrence }
              : {}),
            reminderMinutes: changes.reminderMinutes,
          },
          cal.timezone,
        );
        if (changes.title !== undefined) payload.summary = merged.summary;
        if (changes.description !== undefined)
          payload.description = merged.description;
        if (changes.location !== undefined) payload.location = merged.location;
        if (
          ['start', 'end', 'timezone', 'allDay'].some((k) =>
            Object.hasOwn(changes, k),
          )
        ) {
          payload.start = merged.start;
          payload.end = merged.end;
        }
        if (changes.transparency !== undefined)
          payload.transparency = merged.transparency;
        if (changes.recurrence !== undefined)
          payload.recurrence = merged.recurrence ?? [];
        if (changes.reminderMinutes !== undefined)
          payload.reminders = merged.reminders;
        allowConflict = dtoUpdate.allowConflict ?? false;
        // Persist effective bounds for a fresh pre-write conflict check without modifying untouched provider fields.
        payload.extendedProperties = {
          private: {
            lifeflowCheckStart: JSON.stringify(merged.start),
            lifeflowCheckEnd: JSON.stringify(merged.end),
          },
        };
      }
    }
    const cal = await this.query.owned(userId, calendarId, true);
    if (!cal.enabled)
      throw new ConflictException('Enable the target calendar before writing');
    let conflicts: unknown[] = [];
    if (kind !== 'DELETE') {
      const check =
        kind === 'UPDATE'
          ? {
              start: JSON.parse(
                payload.extendedProperties!.private!.lifeflowCheckStart,
              ) as GoogleEvent['start'],
              end: JSON.parse(
                payload.extendedProperties!.private!.lifeflowCheckEnd,
              ) as GoogleEvent['end'],
            }
          : payload;
      const time = eventWindow(check, cal.timezone);
      if (!time.start || !time.end)
        throw new BadRequestException('Event time is required');
      const availability = await this.query.availability(
        userId,
        time.start.toISOString(),
        time.end.toISOString(),
        cal.id,
        eventId
          ? { calendarId: cal.id, eventId, series: scope === 'SERIES' }
          : undefined,
      );
      if (!availability.available)
        throw new ConflictException(
          'Calendar availability could not be confirmed',
        );
      conflicts = availability.busy;
      if (conflicts.length && !allowConflict)
        throw new ConflictException(
          'Calendar conflict detected; review another slot or explicitly allow the conflict',
        );
    }
    const command = {
      calendarId,
      kind,
      eventId,
      payload,
      expectedEtag,
      accountVersion: cal.account.authVersion,
      source,
      allowConflict,
      scope,
    };
    const previewEvent = { ...payload };
    delete previewEvent.extendedProperties;
    return {
      command,
      operationHash: commandHash(command),
      preview: {
        action: kind,
        calendarId,
        calendarName: cal.summary,
        before,
        event: previewEvent,
        scope,
        source: source ? { kind: source.kind, id: source.id } : null,
        conflicts,
        allowConflict,
        conflictCoverage:
          payload.recurrence?.length || scope === 'SERIES'
            ? 'FIRST_OCCURRENCE_ONLY'
            : 'EVENT',
        externalNotifications: 'none',
        notice:
          'Aprovar autoriza esta operação no Google. Eventos com convidados não são modificados. Recorrências exigem revisão das demais ocorrências.',
      },
    };
  }
  async attach(
    tx: Tx,
    userId: string,
    approvalId: string,
    prepared: CalendarPrepared,
  ) {
    const c = prepared.command;
    return tx.calendarMutation.create({
      data: {
        userId,
        approvalId,
        calendarId: c.calendarId,
        kind: c.kind,
        body: JSON.parse(JSON.stringify(c)) as Prisma.InputJsonValue,
        argumentsHash: prepared.operationHash,
        providerEventId:
          c.eventId ??
          'lf' + createHash('sha256').update(approvalId).digest('hex'),
        expectedEtag: c.expectedEtag,
      },
    });
  }
  async propose(
    userId: string,
    tool: string,
    args: Record<string, unknown>,
    conversationId?: string,
  ) {
    const prepared = await this.prepare(userId, tool, args);
    return this.query.prisma.$transaction(async (tx) => {
      if (
        conversationId &&
        !(await tx.conversation.findFirst({
          where: { id: conversationId, userId },
        }))
      )
        throw new NotFoundException('Conversation not found');
      const conversation = conversationId
        ? { id: conversationId }
        : await tx.conversation.create({
            data: { userId, title: 'Calendar — revisão de alteração' },
          });
      const approval = await tx.toolApproval.create({
        data: {
          conversationId: conversation.id,
          interruptId: 'calendar-local:' + randomUUID(),
          toolName: tool,
          arguments: JSON.parse(JSON.stringify(args)) as Prisma.InputJsonValue,
          toolIndex: 0,
          operationHash: prepared.operationHash,
        },
      });
      const mutation = await this.attach(tx, userId, approval.id, prepared);
      return {
        status: 'pending_approval',
        conversationId: conversation.id,
        pendingApproval: {
          id: approval.id,
          toolName: tool,
          preview: prepared.preview,
        },
        mutationId: mutation.id,
      };
    });
  }
  private result(m: CalendarMutation) {
    return {
      mutationId: m.id,
      status: m.status,
      action: m.kind,
      calendarId: m.calendarId,
      eventId: m.providerEventId,
      ...(m.lastError ? { code: m.lastError } : {}),
    };
  }
  async execute(
    userId: string,
    conversationId: string,
    approvalId: string,
    tool: string,
    args: Record<string, unknown>,
  ) {
    const prisma = this.query.prisma;
    const claim = await prisma.$transaction(async (tx) => {
      // Same lock order as disconnect: account before approval, then claim the outbox.
      await tx.$queryRaw`SELECT a.id FROM "CalendarAccount" a JOIN "CalendarCollection" c ON c."accountId"=a.id JOIN "CalendarMutation" m ON m."calendarId"=c.id WHERE m."approvalId"=${approvalId} AND a."userId"=${userId} FOR UPDATE OF a`;
      await tx.$queryRaw`SELECT id FROM "ToolApproval" WHERE id=${approvalId} FOR UPDATE`;
      const approval = await tx.toolApproval.findFirst({
          where: {
            id: approvalId,
            conversationId,
            toolName: tool,
            decisionApproved: true,
            conversation: { userId },
            status: { in: ['PROCESSING', 'APPROVED', 'FAILED'] },
          },
        }),
        m = await tx.calendarMutation.findFirst({
          where: { approvalId, userId },
        });
      if (
        !approval ||
        !m ||
        canonical(args) !== canonical(approval.arguments) ||
        m.argumentsHash !== approval.operationHash
      )
        throw new ConflictException(
          'A matching explicit Calendar approval is required',
        );
      if (m.status !== 'PENDING') return { mutation: m, claimed: false };
      if (approval.status !== 'PROCESSING')
        throw new ConflictException('Calendar approval is not executing');
      return {
        mutation: await tx.calendarMutation.update({
          where: { id: m.id },
          data: { status: 'SENDING', leaseUntil: new Date(Date.now() + 30000) },
        }),
        claimed: true,
      };
    });
    // Only the transaction that changed PENDING to SENDING may perform the external call.
    if (!claim.claimed) return this.result(claim.mutation);
    return this.perform(userId, claim.mutation);
  }
  private async perform(userId: string, mutation: CalendarMutation) {
    const c = mutation.body as unknown as CalendarPrepared['command'];
    let writeStarted = false;
    try {
      if (commandHash(c) !== mutation.argumentsHash)
        throw new ConflictException(
          'Calendar payload no longer matches its approval',
        );
      const cal = await this.query.owned(userId, mutation.calendarId, true);
      if (!cal.enabled || cal.account.authVersion !== c.accountVersion)
        throw new ConflictException(
          'Calendar authorization changed after approval',
        );
      await this.validSource(userId, c.source);
      const body: GoogleEvent = JSON.parse(
        JSON.stringify(c.payload),
      ) as GoogleEvent;
      if (c.kind !== 'DELETE') {
        const check =
            c.kind === 'UPDATE'
              ? {
                  start: JSON.parse(
                    body.extendedProperties!.private!.lifeflowCheckStart,
                  ) as GoogleEvent['start'],
                  end: JSON.parse(
                    body.extendedProperties!.private!.lifeflowCheckEnd,
                  ) as GoogleEvent['end'],
                }
              : body,
          time = eventWindow(check, cal.timezone);
        if (!c.allowConflict) {
          const availability = await this.query.availability(
            userId,
            time.start!.toISOString(),
            time.end!.toISOString(),
            cal.id,
            c.eventId
              ? {
                  calendarId: cal.id,
                  eventId: c.eventId,
                  series: c.scope === 'SERIES',
                }
              : undefined,
          );
          if (!availability.available || availability.busy.length)
            throw new ConflictException('Availability changed after approval');
        }
        body.extendedProperties = {
          private: { lifeflowMutation: mutation.id },
        };
      }
      writeStarted = true;
      let event: GoogleEvent;
      if (c.kind === 'CREATE')
        event = await this.query.provider.insert(
          userId,
          cal.accountId,
          cal.providerCalendarId,
          { ...body, id: mutation.providerEventId },
        );
      else if (c.kind === 'UPDATE')
        event = await this.query.provider.patch(
          userId,
          cal.accountId,
          cal.providerCalendarId,
          mutation.providerEventId,
          mutation.expectedEtag!,
          body,
        );
      else {
        await this.query.provider.remove(
          userId,
          cal.accountId,
          cal.providerCalendarId,
          mutation.providerEventId,
          mutation.expectedEtag!,
        );
        event = { id: mutation.providerEventId, status: 'cancelled' };
      }
      if (event.id !== mutation.providerEventId)
        throw new Error('Missing expected provider event identity');
      const saved = await this.query.prisma.$transaction(async (tx) => {
        await this.query.store(tx, cal.id, cal.timezone, event, cal.generation);
        return tx.calendarMutation.update({
          where: { id: mutation.id },
          data: {
            status: 'SUCCEEDED',
            leaseUntil: null,
            lastError: null,
            result: { eventId: mutation.providerEventId, action: c.kind },
          },
        });
      });
      return this.result(saved);
    } catch (error) {
      const failure = calendarFailure(error),
        uncertain =
          writeStarted && (failure.retryable || failure.providerStatus === 409);
      const saved = await this.query.prisma.calendarMutation.update({
        where: { id: mutation.id },
        data: {
          status: uncertain ? 'UNKNOWN' : 'FAILED',
          leaseUntil: null,
          lastError:
            error instanceof ConflictException
              ? 'CALENDAR_PRECONDITION_CHANGED'
              : failure.code,
        },
      });
      return this.result(saved);
    }
  }
  async receipt(userId: string, id: string) {
    const mutation = await this.query.prisma.calendarMutation.findFirst({
      where: { id, userId },
    });
    if (!mutation) throw new NotFoundException('Calendar mutation not found');
    return this.result(mutation);
  }
  async reconcile(userId: string, id: string) {
    let m = await this.query.prisma.calendarMutation.findFirst({
      where: { id, userId },
    });
    if (!m) throw new NotFoundException('Calendar mutation not found');
    if (m.status === 'SENDING' && m.leaseUntil && m.leaseUntil > new Date())
      throw new ConflictException('Calendar write is still in flight');
    if (!['UNKNOWN', 'SENDING'].includes(m.status)) return this.result(m);
    const cal = await this.query.owned(userId, m.calendarId),
      c = m.body as unknown as CalendarPrepared['command'];
    let event: GoogleEvent | null = null,
      confirmed = false;
    try {
      event = await this.query.provider.get(
        userId,
        cal.accountId,
        cal.providerCalendarId,
        m.providerEventId,
      );
      if (c.kind === 'DELETE') confirmed = event.status === 'cancelled';
      else if (event.extendedProperties?.private?.lifeflowMutation === m.id) {
        const payload = { ...c.payload };
        delete payload.extendedProperties;
        confirmed = Object.entries(payload).every(([key, value]) => {
          if (key === 'start' || key === 'end')
            return (
              eventWindow(
                { start: event![key], end: event![key] },
                cal.timezone,
              ).start?.toISOString() ===
              eventWindow(
                {
                  start: value as GoogleEvent['start'],
                  end: value as GoogleEvent['end'],
                },
                cal.timezone,
              ).start?.toISOString()
            );
          if (key === 'description' || key === 'location')
            return (event![key] ?? '') === value;
          if (key === 'transparency')
            return (event!.transparency ?? 'opaque') === value;
          if (key === 'reminders') {
            const expected = value as NonNullable<GoogleEvent['reminders']>;
            return (
              (event!.reminders?.useDefault ?? false) ===
                (expected.useDefault ?? false) &&
              canonical(event!.reminders?.overrides ?? []) ===
                canonical(expected.overrides ?? [])
            );
          }
          return canonical(event![key]) === canonical(value);
        });
      }
    } catch (error) {
      if (
        c.kind === 'DELETE' &&
        error instanceof CalendarFailure &&
        [404, 410].includes(error.providerStatus)
      )
        confirmed = true;
      else if (!(
        error instanceof CalendarFailure &&
        [404, 410].includes(error.providerStatus)
      ))
        throw error;
    }
    if (confirmed)
      m = await this.query.prisma.$transaction(async (tx) => {
        await this.query.store(
          tx,
          cal.id,
          cal.timezone,
          event ?? { id: m!.providerEventId, status: 'cancelled' },
          cal.generation,
        );
        return tx.calendarMutation.update({
          where: { id },
          data: {
            status: 'SUCCEEDED',
            leaseUntil: null,
            lastError: null,
            result: {
              eventId: m!.providerEventId,
              action: c.kind,
              reconciled: true,
            },
          },
        });
      });
    return { ...this.result(m), confirmed };
  }
  async decideLocal(
    userId: string,
    approvalId: string,
    approved: boolean,
    alreadyClaimed = false,
  ) {
    const prisma = this.query.prisma,
      approval = await prisma.toolApproval.findFirst({
        where: {
          id: approvalId,
          interruptId: { startsWith: 'calendar-local:' },
          conversation: { userId },
        },
      });
    if (!approval)
      throw new NotFoundException('Local Calendar approval not found');
    if (!alreadyClaimed) {
      const claimed = await prisma.toolApproval.updateMany({
        where: { id: approvalId, status: 'PENDING' },
        data: { status: 'PROCESSING', decisionApproved: approved },
      });
      if (!claimed.count)
        throw new ConflictException('Calendar approval is not pending');
    }
    const mutation = await prisma.calendarMutation.findUniqueOrThrow({
      where: { approvalId },
    });
    let result: ReturnType<CalendarCommands['result']>;
    if (approved)
      result = await this.execute(
        userId,
        approval.conversationId,
        approvalId,
        approval.toolName,
        approval.arguments as Record<string, unknown>,
      );
    else
      result = this.result(
        await prisma.calendarMutation.update({
          where: { id: mutation.id },
          data: { status: 'CANCELLED' },
        }),
      );
    const reply = !approved
      ? 'Operação de calendário rejeitada. Nenhuma alteração executada.'
      : result.status === 'SUCCEEDED'
        ? 'Operação de calendário confirmada: ' +
          result.action +
          '. ID: ' +
          result.eventId +
          '.'
        : 'Operação de calendário não confirmada: ' +
          result.status +
          '. Consulte a mutação ' +
          result.mutationId +
          ' antes de tentar outra alteração.';
    const assistant = await prisma.$transaction(async (tx) => {
      await tx.toolApproval.update({
        where: { id: approvalId },
        data: {
          status: approved ? 'APPROVED' : 'REJECTED',
          decidedAt: new Date(),
        },
      });
      return tx.chatMessage.create({
        data: {
          conversationId: approval.conversationId,
          role: 'ASSISTANT',
          content: reply,
          model: 'calendar-local',
        },
      });
    });
    return {
      conversationId: approval.conversationId,
      status: 'completed',
      approval: { id: approvalId, status: approved ? 'APPROVED' : 'REJECTED' },
      assistantMessage: assistant,
      pendingApproval: null,
      mutation: result,
    };
  }
}
