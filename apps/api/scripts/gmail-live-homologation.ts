import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { GmailSyncEngine } from '../src/gmail/gmail-sync-engine.service';
import { GmailReaderService } from '../src/gmail/gmail-reader.service';
import { GmailProcessingService } from '../src/gmail/gmail-processing.service';
import { enqueueGmailJob } from '../src/gmail/gmail-jobs';
import { liveApi, liveIdentity, closeLiveSession } from './live-session';
import { modelSafeText } from '../src/gmail/gmail-model-safety';
process.env.GMAIL_SYNC_WORKER_ENABLED = 'false';
process.env.GMAIL_PROCESSING_WORKER_ENABLED = 'false';
process.env.GMAIL_DIGEST_WORKER_ENABLED = 'false';
const root = resolve(__dirname, '../../../..');
const privateState = join(tmpdir(), 'lifeflow-phase3-homologation-state.json');
const reportPath = join(root, 'ml/evaluation/phase3_real_homologation.json');
type State = {
  messageIds: string[];
  allMessageIds?: string[];
  accountId: string;
  userId: string;
  conversationId?: string;
  draftId?: string;
  approvalId?: string;
  recoveryJobId?: string;
};
type Check = {
  step: string;
  status: string;
  timestamp: string;
  [key: string]: unknown;
};
const ref = (value: string) =>
  createHash('sha256').update(value).digest('hex').slice(0, 12);
const state = (): State =>
  JSON.parse(readFileSync(privateState, 'utf8')) as State;
const save = (value: State) =>
  writeFileSync(privateState, JSON.stringify(value), 'utf8');
function record(
  step: string,
  status: string,
  details: Record<string, unknown> = {},
) {
  const report = existsSync(reportPath)
    ? (JSON.parse(readFileSync(reportPath, 'utf8')) as { checks: Check[] })
    : { checks: [] };
  const check = {
    step,
    status,
    timestamp: new Date().toISOString(),
    ...details,
  };
  report.checks.push(check);
  mkdirSync(dirname(reportPath), { recursive: true });
  writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
  console.log(JSON.stringify(check));
}
const wait = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
async function main() {
  const action = process.argv[2] ?? 'preflight';
  const identity = await liveIdentity();
  const current = existsSync(privateState)
    ? state()
    : { ...identity, messageIds: [] };
  if (
    current.userId !== identity.userId ||
    current.accountId !== identity.accountId
  )
    throw new Error('Live account changed');
  save(current);
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: false,
  });
  try {
    const prisma = app.get(PrismaService);
    if (action === 'preflight') {
      const p = await liveApi<{
        messagesTotal: number;
        threadsTotal: number;
        historyId: string | null;
      }>(
        '/integrations/gmail/accounts/' +
          identity.accountId +
          '/history/profile',
      );
      record(action, 'PASSED', {
        accountRef: ref(identity.accountId),
        authenticated: true,
        mailboxMessages: p.messagesTotal,
        mailboxThreads: p.threadsTotal,
        historyCursorPresent: Boolean(p.historyId),
        automaticWorkers: false,
        sendingAllowed: false,
      });
    } else if (action === 'sync') {
      const accepted = await liveApi<{ accepted: boolean }>(
        '/integrations/gmail/accounts/' + identity.accountId + '/sync?limit=10',
        'POST',
      );
      const before = await prisma.gmailMessage.count({
        where: { gmailAccountId: identity.accountId },
      });
      const batches: Awaited<ReturnType<GmailSyncEngine['runBatch']>>[] = [];
      for (let i = 0; i < 2; i++)
        batches.push(
          await app
            .get(GmailSyncEngine)
            .runBatch(identity.userId, identity.accountId, 10),
        );
      const after = await prisma.gmailMessage.count({
        where: { gmailAccountId: identity.accountId },
      });
      const sync = await prisma.gmailSyncState.findUniqueOrThrow({
        where: { gmailAccountId: identity.accountId },
      });
      record(action, 'PASSED', {
        httpAccepted: accepted.accepted,
        batches: batches.map((b) => ({
          processed: b.processed,
          phase: b.phase,
          hasMore: b.hasMore,
        })),
        localMessagesBefore: before,
        localMessagesAfter: after,
        checkpointPersisted: Boolean(sync.bootstrapPageToken),
        bootstrapStatus: sync.bootstrapStatus,
        scope: 'two real batches, not full mailbox bootstrap',
      });
    } else if (action === 'deadline_candidates') {
      const page = await app
        .get(GmailReaderService)
        .listMessages(
          identity.userId,
          identity.accountId,
          6,
          undefined,
          '{prazo vence vencimento deadline} newer_than:1y -in:spam -in:trash -subject:senha -subject:password',
        );
      const ids = page.messages
        .map((m) => m.id)
        .filter((id): id is string => Boolean(id));
      const before = await prisma.gmailSyncState.findUniqueOrThrow({
        where: { gmailAccountId: identity.accountId },
      });
      const result = ids.length
        ? await app
            .get(GmailSyncEngine)
            .runSelected(identity.userId, identity.accountId, ids)
        : { processed: 0 };
      const after = await prisma.gmailSyncState.findUniqueOrThrow({
        where: { gmailAccountId: identity.accountId },
      });
      record(action, 'PASSED', {
        candidateMessages: ids.length,
        processed: result.processed,
        cursorPreserved:
          before.lastHistoryId === after.lastHistoryId &&
          before.bootstrapPageToken === after.bootstrapPageToken,
      });
    } else if (action === 'select') {
      const messages = await prisma.gmailMessage.findMany({
        where: {
          gmailAccountId: identity.accountId,
          contentHash: { not: null },
        },
        orderBy: { receivedAt: 'desc' },
        take: 60,
      });
      const eligible = messages.filter(
        (m) =>
          m.bodyText &&
          !m.labelIds.some((label) =>
            ['SPAM', 'TRASH', 'SENT'].includes(label),
          ) &&
          !/senha|password|reset|verify|verification|c[oó]digo de|autentica|sign.in|security|seguran[çc]a|login|one.?time|otp|confirm[a-zãç]*.{0,25}(conta|e.?mail)/i.test(
            m.subject ?? '',
          ),
      );
      const score = (m: (typeof eligible)[number]) =>
        5 *
          Number(
            /prazo|venc|fatura|boleto|deadline|due|pagamento/i.test(
              m.subject ?? '',
            ),
          ) +
        3 *
          Number(
            /prazo|vencimento|vence|deadline|due date/i.test(m.bodyText ?? ''),
          ) +
        2 *
          Number(
            /\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|\d{4}-\d{2}-\d{2}/.test(
              m.bodyText ?? '',
            ),
          );
      const sorted = eligible.sort((a, b) => score(b) - score(a));
      const selected = sorted.slice(0, 3).map((m) => m.id);
      current.allMessageIds = [
        ...new Set([
          ...(current.allMessageIds ?? current.messageIds),
          ...selected,
        ]),
      ];
      current.messageIds = selected;
      save(current);
      if (!current.messageIds.length)
        throw new Error('No eligible plain-text emails found');
      for (const m of sorted.slice(0, 3))
        await prisma.$transaction(async (tx) => {
          await enqueueGmailJob(tx, m.id, m.contentHash!);
          await enqueueGmailJob(
            tx,
            m.id,
            m.contentHash!,
            'INDEX',
            'gmail-embedding-v1',
          );
        });
      // Target only the authorized sample; other real jobs remain intact and deferred.
      await prisma.gmailWorkJob.updateMany({
        where: {
          message: { gmailAccountId: identity.accountId },
          messageId: { in: current.messageIds },
          status: 'PENDING',
        },
        data: { availableAt: new Date(0) },
      });
      record(action, 'PASSED', {
        sampleSize: current.messageIds.length,
        messageRefs: current.messageIds.map(ref),
        bodyFormat: 'existing plain text',
        sensitiveSubjectFilter: true,
      });
    } else if (action === 'manual_retry') {
      const failed = await prisma.gmailWorkJob.findMany({
        where: {
          messageId: { in: current.allMessageIds ?? current.messageIds },
          status: 'FAILED',
        },
        select: { id: true, attempts: true, lastError: true },
      });
      await prisma.gmailWorkJob.updateMany({
        where: { id: { in: failed.map((j) => j.id) }, status: 'FAILED' },
        data: {
          status: 'PENDING',
          attempts: 0,
          ownerId: null,
          leaseExpiresAt: null,
          availableAt: new Date(0),
        },
      });
      record(action, 'READY', {
        explicitRetryAfterExhaustion: true,
        priorFailures: failed.map((j) => ({
          jobRef: ref(j.id),
          attempts: j.attempts,
          code: j.lastError,
        })),
      });
    } else if (action === 'retry_evidence' || action === 'retry_validation') {
      const retried = await prisma.gmailWorkJob.updateMany({
        where: {
          messageId: { in: current.allMessageIds ?? current.messageIds },
          kind: 'ANALYZE',
          status: 'FAILED',
          lastError: { in: ['UNSUPPORTED_EVIDENCE', 'MODEL_RESPONSE_INVALID'] },
          attempts: { lt: 3 },
        },
        data: {
          status: 'PENDING',
          ownerId: null,
          leaseExpiresAt: null,
          availableAt: new Date(0),
        },
      });
      record(action, 'READY', {
        retried: retried.count,
        attemptsPreserved: true,
      });
    } else if (action === 'process') {
      const workIds = current.allMessageIds ?? current.messageIds;
      const jobs = await prisma.gmailWorkJob.findMany({
        where: {
          messageId: { in: workIds },
          status: { in: ['PENDING', 'PROCESSING'] },
        },
      });
      for (let i = 0; i < jobs.length * 3 + 1; i++) {
        const remaining = await prisma.gmailWorkJob.findMany({
          where: {
            messageId: { in: workIds },
            status: { in: ['PENDING', 'PROCESSING'] },
          },
        });
        if (!remaining.length) break;
        const earliest = Math.min(
          ...remaining.map((j) => j.availableAt.getTime()),
        );
        if (earliest > Date.now())
          await wait(Math.min(15000, earliest - Date.now() + 100));
        await app.get(GmailProcessingService).processOne('ALL', workIds);
        const snapshot = await prisma.gmailWorkJob.findMany({
          where: { messageId: { in: workIds } },
          select: { kind: true, status: true, attempts: true, lastError: true },
        });
        record('processing_progress', 'OBSERVED', { jobs: snapshot });
      }
      const messages = await prisma.gmailMessage.findMany({
        where: { id: { in: workIds } },
      });
      const jobsAfter = await prisma.gmailWorkJob.findMany({
        where: { messageId: { in: workIds } },
        select: { kind: true, status: true, attempts: true, lastError: true },
      });
      const chunks = await prisma.gmailEmbeddingChunk.count({
        where: { messageId: { in: workIds } },
      });
      record(
        action,
        jobsAfter.every((j) => j.status === 'COMPLETED')
          ? 'PASSED'
          : 'INCOMPLETE',
        {
          jobs: jobsAfter,
          indexedChunks: chunks,
          analyses: messages.map((m) => ({
            messageRef: ref(m.id),
            category: m.category,
            priority: m.priority,
            summaryPresent: Boolean(m.aiSummary),
            requiresAction: m.requiresAction,
            requiresReply: m.requiresReply,
            deadlinePresent: Boolean(m.deadlineAt),
            analysisVersion: m.analysisVersion,
            processed: Boolean(m.processedAt),
          })),
        },
      );
    } else if (action === 'search') {
      const m = await prisma.gmailMessage.findUniqueOrThrow({
        where: { id: current.messageIds[0] },
      });
      const query = (m.subject ?? '').slice(0, 160) || 'mensagem';
      const base = '/integrations/gmail/accounts/' + identity.accountId;
      const text = await liveApi<{ id: string; reference: string }[]>(
        base + '/search?mode=text&q=' + encodeURIComponent(query),
      );
      const hybrid = await liveApi<{ id: string; reference: string }[]>(
        base + '/search?mode=hybrid&q=' + encodeURIComponent(query),
      );
      const rag = await liveApi<{
        answer: string;
        citations: string[];
        insufficient_context: boolean;
        sources: { reference: string }[];
      }>(base + '/ask', 'POST', {
        q:
          'O que a mensagem sobre "' +
          query +
          '" informa? Responda somente com evidências dos e-mails e cite as fontes.',
      });
      const allowed = new Set(rag.sources.map((s) => s.reference));
      record(
        action,
        hybrid.some((h) => h.id === m.id) &&
          rag.citations.every((c) => allowed.has(c))
          ? 'PASSED'
          : 'REVIEW_REQUIRED',
        {
          textResults: text.length,
          hybridResults: hybrid.length,
          targetInHybrid: hybrid.some((h) => h.id === m.id),
          ragAnswerPresent: Boolean(rag.answer),
          ragCitationCount: rag.citations.length,
          ragCitationsValid: rag.citations.every((c) => allowed.has(c)),
          insufficientContext: rag.insufficient_context,
          queryRef: ref(query),
        },
      );
    } else if (action === 'chat') {
      const response = await liveApi<{
        conversationId: string;
        status: string;
        assistantMessage?: { content: string };
        pendingApproval?: { id: string };
      }>('/chat/messages', 'POST', {
        message:
          'Consulte a mensagem local ' +
          current.messageIds[0] +
          ' da conta Gmail ' +
          identity.accountId +
          '. Informe o assunto, se exige resposta e se há prazo. Cite a referência gmail:' +
          current.messageIds[0] +
          '. Use a ferramenta de leitura Gmail; não prepare nem envie e-mails.',
      });
      current.conversationId = response.conversationId;
      save(current);
      record(
        action,
        response.status === 'completed' ? 'PASSED' : 'INCOMPLETE',
        {
          responseStatus: response.status,
          conversationRef: ref(response.conversationId),
          answerPresent: Boolean(response.assistantMessage?.content),
          referencePresent:
            response.assistantMessage?.content.includes(
              'gmail:' + current.messageIds[0],
            ) ?? false,
          pendingApproval: Boolean(response.pendingApproval),
        },
      );
    } else if (action === 'draft') {
      const base = '/integrations/gmail/accounts/' + identity.accountId;
      const draft = await liveApi<{
        id: string;
        body: string;
        contentHash: string;
        status: string;
      }>(base + '/drafts/generate', 'POST', {
        messageId: current.messageIds[0],
        instructions:
          'Prepare somente um rascunho curto de agradecimento em português. Não assuma compromissos nem confirme pagamentos. Não envie nada.',
      });
      current.draftId = draft.id;
      save(current);
      const pending = await liveApi<{
        pendingApproval: {
          id: string;
          status: string;
          arguments: { draft_id: string; draft_hash: string };
        };
        draft: { contentHash: string };
      }>(
        '/integrations/gmail/drafts/' + draft.id + '/request-approval',
        'POST',
      );
      current.approvalId = pending.pendingApproval.id;
      save(current);
      const before = await prisma.gmailReplyDraft.findUniqueOrThrow({
        where: { id: draft.id },
      });
      const decision = await liveApi<{ approval: { status: string } }>(
        '/chat/approvals/' + pending.pendingApproval.id + '/decision',
        'POST',
        { approved: false },
      );
      const after = await prisma.gmailReplyDraft.findUniqueOrThrow({
        where: { id: draft.id },
      });
      record(
        action,
        draft.body &&
          pending.pendingApproval.status === 'PENDING' &&
          decision.approval.status === 'REJECTED' &&
          after.status === 'DRAFT'
          ? 'PASSED'
          : 'INCOMPLETE',
        {
          draftRef: ref(draft.id),
          draftBodyPresent: Boolean(draft.body),
          approvalRequested: true,
          approvedHashMatches:
            pending.pendingApproval.arguments.draft_hash === draft.contentHash,
          userDecision: 'REJECTED',
          draftStatusBefore: before.status,
          draftStatusAfter: after.status,
          providerMessageIdPresent: Boolean(after.providerMessageId),
          sendingExecuted: false,
          positiveSendNotTested: true,
        },
      );
    } else if (action === 'recovery_prepare') {
      const m = await prisma.gmailMessage.findUniqueOrThrow({
        where: { id: current.messageIds[0] },
      });
      const job = await prisma.gmailWorkJob.findUniqueOrThrow({
        where: { messageId_kind: { messageId: m.id, kind: 'ANALYZE' } },
      });
      // Explicit live re-analysis of one authorized message; preserve previously valid analysis.
      await prisma.gmailWorkJob.update({
        where: { id: job.id },
        data: {
          status: 'PENDING',
          attempts: 0,
          availableAt: new Date(0),
          ownerId: null,
          leaseExpiresAt: null,
          lastError: null,
        },
      });
      current.recoveryJobId = job.id;
      save(current);
      record(action, 'READY', { messageRef: ref(m.id), jobRef: ref(job.id) });
    } else if (action === 'recovery_attempt') {
      const target = await prisma.gmailWorkJob.findUniqueOrThrow({
        where: { id: current.recoveryJobId! },
      });
      await app
        .get(GmailProcessingService)
        .processOne('ANALYZE', [target.messageId]);
      const job = await prisma.gmailWorkJob.findUniqueOrThrow({
        where: { id: current.recoveryJobId! },
      });
      record(action, job.status === 'COMPLETED' ? 'RECOVERED' : job.status, {
        attempts: job.attempts,
        lastError: job.lastError,
        nextRunInMs: Math.max(0, job.availableAt.getTime() - Date.now()),
        jobRef: ref(job.id),
      });
    } else if (action === 'review_local' || action === 'review_current') {
      const scrub = (value: string) =>
        value
          .replace(/https?:\/\/\S+/g, '[URL]')
          .replace(/[\w.+-]+@[\w.-]+/g, '[email]')
          .replace(/\b\d{5,}\b/g, '[number]')
          .replace(/\b[A-Za-z0-9_-]{32,}\b/g, '[identifier]');
      const messages = await prisma.gmailMessage.findMany({
        where: {
          id: {
            in:
              action === 'review_current'
                ? current.messageIds
                : (current.allMessageIds ?? current.messageIds),
          },
        },
      });
      for (const m of messages) {
        const a = m.analysis as { evidence?: string[] } | null;
        const body = m.bodyText ?? m.snippet ?? '';
        const cue = body.search(
          /prazo|vencimento|vence|deadline|due date|expir|until/i,
        );
        console.log(
          JSON.stringify({
            messageRef: ref(m.id),
            category: m.category,
            priority: m.priority,
            subject: scrub(modelSafeText(m.subject ?? '')),
            summary: scrub(modelSafeText(m.aiSummary ?? '')),
            requiresAction: m.requiresAction,
            extractedDeadline: m.deadlineAt?.toISOString() ?? null,
            action: scrub(modelSafeText(m.actionDescription ?? '')),
            evidence: a?.evidence?.map((q) => scrub(modelSafeText(q))),
            sourceExcerpt: scrub(
              modelSafeText(
                body.slice(
                  Math.max(0, cue - 150),
                  Math.max(0, cue - 150) + 900,
                ),
              ),
            ),
          }),
        );
      }
    } else if (action === 'deadline_catalog') {
      const rows = await prisma.gmailMessage.findMany({
        where: { gmailAccountId: identity.accountId },
        orderBy: { updatedAt: 'desc' },
        take: 20,
      });
      for (const m of rows) {
        const text = m.bodyText ?? m.snippet ?? '';
        console.log(
          JSON.stringify({
            messageRef: ref(m.id),
            bodyCharacters: m.bodyText?.length ?? 0,
            htmlCharacters: m.bodyHtml?.length ?? 0,
            subject: modelSafeText(m.subject ?? '').replace(
              /[\w.+-]+@[\w.-]+/g,
              '[email]',
            ),
            sample: modelSafeText(text)
              .replace(/[\w.+-]+@[\w.-]+/g, '[email]')
              .slice(0, 180),
          }),
        );
      }
    } else if (action === 'deadline_explicit') {
      const page = await app
        .get(GmailReaderService)
        .listMessages(
          identity.userId,
          identity.accountId,
          15,
          undefined,
          (
            process.argv[3] ??
            'subject:(vencimento OR boleto OR prazo OR fatura OR vencida OR lembrete) -in:spam -in:trash -in:sent'
          ).slice(0, 1000),
        );
      const ids = (page.messages ?? []).flatMap((m) => (m.id ? [m.id] : []));
      if (!ids.length) {
        record(action, 'NO_CANDIDATES');
        return;
      }
      await app
        .get(GmailSyncEngine)
        .runSelected(identity.userId, identity.accountId, ids);
      const rows = await prisma.gmailMessage.findMany({
        where: {
          gmailAccountId: identity.accountId,
          gmailMessageId: { in: ids },
        },
      });
      const score = (m: (typeof rows)[number]) => {
        const text = (m.subject ?? '') + '\n' + (m.bodyText ?? '');
        if (
          /senha|password|confirm[a-zãç]*.{0,25}(conta|e.?mail)|c[oó]digo de/i.test(
            m.subject ?? '',
          )
        )
          return -1;
        const dates = [
          ...text.matchAll(
            /\b(?:\d{1,2}[/-]\d{1,2}(?:[/-]\d{2,4})?|\d{1,2} de (?:janeiro|fevereiro|mar[çc]o|abril|maio|junho|julho|agosto|setembro|outubro|novembro|dezembro))\b/gi,
          ),
        ].length;
        return /vencimento|vence|prazo|at[eé] o dia|data limite|expir[ae]|deadline/i.test(
          text,
        )
          ? dates + Number(/expir[ae]|deadline/i.test(m.subject ?? ''))
          : 0;
      };
      const selected = rows.sort((a, b) => score(b) - score(a))[0];
      if (!selected || score(selected) <= 0) {
        record(action, 'NO_EXPLICIT_DATE', { candidates: rows.length });
        return;
      }
      current.messageIds = [selected.id];
      current.allMessageIds = [
        ...new Set([...(current.allMessageIds ?? []), selected.id]),
      ];
      save(current);
      await prisma.$transaction((tx) =>
        enqueueGmailJob(tx, selected.id, selected.contentHash!),
      );
      record(action, 'READY', {
        messageRef: ref(selected.id),
        candidates: rows.length,
        explicitDeadlineSignals: score(selected),
      });
    } else if (action === 'process_pending_once') {
      const pending = await prisma.gmailWorkJob.findFirst({
        where: {
          messageId: { in: current.allMessageIds ?? current.messageIds },
          kind: 'ANALYZE',
          status: 'PENDING',
          availableAt: { lte: new Date() },
        },
        orderBy: { availableAt: 'asc' },
      });
      if (!pending) record(action, 'NO_DUE_JOB');
      else {
        await app
          .get(GmailProcessingService)
          .processOne('ANALYZE', [pending.messageId]);
        const job = await prisma.gmailWorkJob.findUniqueOrThrow({
          where: { id: pending.id },
        });
        const message = await prisma.gmailMessage.findUniqueOrThrow({
          where: { id: pending.messageId },
        });
        record(action, job.status, {
          messageRef: ref(message.id),
          attempts: job.attempts,
          lastError: job.lastError,
          category: message.category,
          priority: message.priority,
          summaryPresent: Boolean(message.aiSummary),
          requiresAction: message.requiresAction,
          deadlinePresent: Boolean(message.deadlineAt),
        });
      }
    } else if (action === 'index_current_once') {
      await app
        .get(GmailProcessingService)
        .processOne('INDEX', current.messageIds);
      const jobs = await prisma.gmailWorkJob.findMany({
        where: { messageId: { in: current.messageIds }, kind: 'INDEX' },
      });
      record(
        action,
        jobs.every((j) => j.status === 'COMPLETED') ? 'PASSED' : 'INCOMPLETE',
        {
          jobs: jobs.map((j) => ({
            status: j.status,
            attempts: j.attempts,
            lastError: j.lastError,
          })),
        },
      );
    } else if (action === 'verification_snapshot') {
      const scoped = current.allMessageIds ?? current.messageIds;
      const messages = await prisma.gmailMessage.findMany({
        where: { id: { in: scoped } },
      });
      const positive = messages.find((m) => m.deadlineAt);
      const source = positive
        ? modelSafeText(
            (positive.subject ?? '') + '\n' + (positive.bodyText ?? ''),
          )
        : '';
      const literal =
        (positive?.analysis as { evidence?: string[] } | null)?.evidence?.every(
          (q) => source.includes(q),
        ) ?? false;
      // Independent comparison with the absolute English date in the real source.
      const date = source.match(
        /at (\d{1,2}):(\d{2})(am|pm) ([+-]\d{2}) on \w+, (\w+) (\d{1,2})/i,
      );
      const months = [
        'january',
        'february',
        'march',
        'april',
        'may',
        'june',
        'july',
        'august',
        'september',
        'october',
        'november',
        'december',
      ];
      const expected =
        date && positive
          ? Date.UTC(
              (positive.receivedAt ?? positive.createdAt).getUTCFullYear(),
              months.indexOf(date[5].toLowerCase()),
              Number(date[6]),
              (Number(date[1]) % 12) +
                (date[3].toLowerCase() === 'pm' ? 12 : 0) -
                Number(date[4]),
              Number(date[2]),
            )
          : null;
      const deadlineMatchesSource =
        expected !== null && positive?.deadlineAt?.getTime() === expected;
      const indexJobs = await prisma.gmailWorkJob.findMany({
        where: { messageId: { in: scoped }, kind: 'INDEX' },
      });
      const chunks = await prisma.gmailEmbeddingChunk.count({
        where: { messageId: { in: scoped } },
      });
      const sync = await prisma.gmailSyncState.findUniqueOrThrow({
        where: { gmailAccountId: identity.accountId },
      });
      const draft = current.draftId
        ? await prisma.gmailReplyDraft.findUniqueOrThrow({
            where: { id: current.draftId },
          })
        : null;
      const approval = current.approvalId
        ? await prisma.toolApproval.findUniqueOrThrow({
            where: { id: current.approvalId },
          })
        : null;
      const usage = await prisma.geminiDailyUsage.findMany({
        where: { scope: 'default' },
        orderBy: { day: 'desc' },
        take: 1,
      });
      const report = JSON.parse(readFileSync(reportPath, 'utf8')) as {
        checks: Check[];
      };
      const priorFlows = ['search', 'chat', 'draft'].every((step) =>
        report.checks.some((c) => c.step === step && c.status === 'PASSED'),
      );
      const passed =
        messages.every((m) => m.processingStatus === 'COMPLETED') &&
        deadlineMatchesSource &&
        literal &&
        indexJobs.every((j) => j.status === 'COMPLETED') &&
        priorFlows &&
        draft?.status === 'DRAFT' &&
        !draft.providerMessageId &&
        approval?.status === 'REJECTED';
      record(action, passed ? 'PASSED' : 'INCOMPLETE', {
        localMessages: await prisma.gmailMessage.count({
          where: { gmailAccountId: identity.accountId },
        }),
        sampleMessages: messages.length,
        completedAnalyses: messages.filter(
          (m) => m.processingStatus === 'COMPLETED',
        ).length,
        indexedMessages: indexJobs.filter((j) => j.status === 'COMPLETED')
          .length,
        indexedChunks: chunks,
        positiveDeadlinePresent: Boolean(positive),
        deadlineMatchesLiteralSource: deadlineMatchesSource,
        literalEvidenceVerified: literal,
        priorRealFlowsPassed: priorFlows,
        draftStillLocal: draft?.status === 'DRAFT',
        sendingExecuted: Boolean(draft?.providerMessageId),
        approvalStatus: approval?.status,
        bootstrapStatus: sync.bootstrapStatus,
        fullMailboxImported: false,
        automaticSyncRequested: sync.syncRequested,
        geminiUsage: usage.map((u) => ({
          day: u.day,
          calls: u.calls,
          limit: 20,
        })),
      });
    } else if (action === 'session_cleanup') {
      await closeLiveSession();
      record(action, 'PASSED', {
        sessionRevoked: true,
        temporaryCredentialFileRemoved: true,
        gmailDisconnected: false,
      });
    } else if (action === 'wait_for_quota') {
      const jobs = await prisma.gmailWorkJob.findMany({
        where: {
          messageId: { in: current.allMessageIds ?? current.messageIds },
          status: 'PENDING',
          lastError: 'PROVIDER_RATE_LIMIT',
        },
      });
      record(action, 'WAITING', {
        userDecision: 'WAIT_FOR_PROVIDER_QUOTA',
        automaticResumption: false,
        jobs: jobs.map((j) => ({
          jobRef: ref(j.id),
          messageRef: ref(j.messageId),
          attempts: j.attempts,
          nextRunAt: j.availableAt.toISOString(),
        })),
      });
    } else if (action === 'pause_sample_sync') {
      const paused = await prisma.gmailSyncState.updateMany({
        where: {
          gmailAccountId: identity.accountId,
          lockOwnerId: null,
          syncRequested: true,
        },
        data: { syncRequested: false, nextRunAt: null },
      });
      record(action, 'PASSED', {
        queuedRequestPaused: Boolean(paused.count),
        checkpointPreserved: true,
        automaticFullImport: false,
      });
    } else if (action === 'source_quality') {
      const messages = await prisma.gmailMessage.findMany({
        where: { id: { in: current.allMessageIds ?? current.messageIds } },
      });
      const jobs = await prisma.gmailWorkJob.findMany({
        where: {
          messageId: { in: current.allMessageIds ?? current.messageIds },
        },
        select: {
          messageId: true,
          kind: true,
          status: true,
          lastError: true,
          attempts: true,
          availableAt: true,
        },
      });
      record(action, 'OBSERVED', {
        sources: messages.map((m) => ({
          messageRef: ref(m.id),
          bodyCharacters: m.bodyText?.length ?? 0,
          replacementCharacters: (m.bodyText?.match(/\uFFFD/g) ?? []).length,
          explicitDateSignals: (
            m.bodyText?.match(
              /\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}|\d{4}-\d{2}-\d{2}/g,
            ) ?? []
          ).length,
          deadlineCue: /prazo|vencimento|vence|deadline|due date/i.test(
            m.bodyText ?? '',
          ),
        })),
        jobs: jobs.map((j) => ({
          messageRef: ref(j.messageId),
          kind: j.kind,
          status: j.status,
          lastError: j.lastError,
          attempts: j.attempts,
          nextRunInMs: Math.max(0, j.availableAt.getTime() - Date.now()),
        })),
      });
    } else if (action === 'dashboard') {
      const base = '/integrations/gmail/accounts/' + identity.accountId;
      const stats = await liveApi<{ total: number; unread: number }>(
        base + '/dashboard',
      );
      const pending = await liveApi<unknown[]>(base + '/pending');
      const digest = await liveApi<{
        total: number;
        analyzed: number;
        highlights: unknown[];
      }>(base + '/digest?days=7');
      record(action, 'PASSED', {
        totalMessages: stats.total,
        unread: stats.unread,
        pendingCount: pending.length,
        digestTotal: digest.total,
        digestAnalyzed: digest.analyzed,
        digestHighlights: digest.highlights.length,
      });
    } else throw new Error('Unknown live action');
  } finally {
    await app.close();
  }
}
void main().catch((error: unknown) => {
  const e = error as {
    status?: number;
    name?: string;
    code?: string;
    getStatus?: () => number;
  };
  record(process.argv[2] ?? 'preflight', 'FAILED', {
    errorType: e.name ?? 'Error',
    httpStatus: e.status ?? e.getStatus?.() ?? null,
    failureCode:
      typeof e.code === 'string' && /^[A-Z_]{1,60}$/.test(e.code)
        ? e.code
        : null,
  });
  process.exitCode = 1;
});
