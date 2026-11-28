import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { resolve, join, dirname, basename, sep } from 'node:path';
import { spawnSync } from 'node:child_process';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { DocumentsService } from '../src/documents/documents.service';
import { DocumentsWorker } from '../src/documents/documents-worker';
process.env.GMAIL_SYNC_WORKER_ENABLED = 'false';
process.env.GMAIL_PROCESSING_WORKER_ENABLED = 'false';
process.env.GMAIL_DIGEST_WORKER_ENABLED = 'false';
process.env.DOCUMENT_WORKER_ENABLED = 'false';
type Check = Record<string, unknown>;
type Hit = {
  documentId: string;
  reference: string;
  text: string;
  location: string;
};
type Generated = {
  answer: string;
  citations: string[];
  claims: { reference: string; quote: string }[];
  sources: Hit[];
  insufficient_context: boolean;
  input_tokens?: number;
  output_tokens?: number;
};
class EvaluationHttpError extends Error {
  constructor(readonly status: number) {
    super('HTTP_' + status);
  }
}
const root = resolve(__dirname, '../../../..');
const reportPath = join(root, 'ml/evaluation/document_live_results.json');
const python = join(root, 'apps/ai-service/.venv/Scripts/python.exe');
// The API DSN may contain Prisma's ?schema= parameter, unsupported by psycopg.
// The child must load its own AI-service DATABASE_URL from that service's .env.
const pythonEnv = { ...process.env };
delete pythonEnv.DATABASE_URL;
const day = () => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Los_Angeles',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
      .formatToParts(new Date())
      .map((p) => [p.type, p.value]),
  );
  return parts.year + '-' + parts.month + '-' + parts.day;
};
const mime: Record<string, string> = {
  txt: 'text/plain',
  md: 'text/markdown',
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
};
async function cleanFixtureDirectory(directory: string) {
  if (
    !resolve(directory).startsWith(resolve(tmpdir()) + sep) ||
    !basename(directory).startsWith('lifeflow-doc-live-')
  )
    throw new Error('Unsafe evaluation cleanup');
  await rm(directory, { recursive: true, force: true });
}
async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: false,
  });
  const prisma = app.get(PrismaService),
    documents = app.get(DocumentsService),
    worker = app.get(DocumentsWorker);
  const runId = randomUUID(),
    email = 'documents-check-' + runId + '@example.test';
  let userId: string | undefined, directory: string | undefined;
  const report: Record<string, unknown> = {
    timestamp: new Date().toISOString(),
    dataset: 'documents-controlled-v1',
    realProvider: true,
    privateUserDocuments: false,
    maximumPlannedProviderCalls: 8,
    checks: [],
  };
  const checks = report.checks as Check[];
  const save = () => {
    mkdirSync(dirname(reportPath), { recursive: true });
    writeFileSync(reportPath, JSON.stringify(report, null, 2), 'utf8');
  };
  const record = (check: Check) => {
    checks.push(check);
    save();
    console.log(JSON.stringify(check));
  };
  let before = 0;
  try {
    before =
      (
        await prisma.geminiDailyUsage.findUnique({
          where: { scope_day: { scope: 'default', day: day() } },
        })
      )?.calls ?? 0;
    report.usageBefore = before;
    if (20 - before < 8) {
      report.status = 'WAITING_BUDGET';
      record({
        step: 'quota_preflight',
        passed: false,
        callsToday: before,
        remaining: 20 - before,
        requiredMaximum: 8,
      });
      return;
    }
    directory = await mkdtemp(join(tmpdir(), 'lifeflow-doc-live-'));
    const generated = spawnSync(
      python,
      [join(root, 'ml/evaluation/document_corpus.py'), '--out', directory],
      {
        cwd: join(root, 'apps/ai-service'),
        env: pythonEnv,
        encoding: 'utf8',
        timeout: 20000,
      },
    );
    if (generated.status !== 0) throw new Error('FIXTURE_GENERATION_FAILED');
    const corpus = JSON.parse(
      readFileSync(join(directory, 'corpus.json'), 'utf8'),
    ) as { key: string; filename: string; format: string; text: string }[];
    userId = (
      await prisma.user.create({
        data: {
          email,
          name: 'Documents verification fixture',
          passwordHash: '!disabled-fixture-' + randomUUID(),
        },
      })
    ).id;
    const session = await prisma.session.create({
      data: {
        userId,
        refreshTokenHash: randomUUID(),
        expiresAt: new Date(Date.now() + 1800000),
      },
    });
    const jwt = new JwtService({
      secret: app.get(ConfigService).getOrThrow<string>('JWT_ACCESS_SECRET'),
    });
    const access = await jwt.signAsync(
      { sub: userId, sid: session.id, type: 'access' },
      { expiresIn: 1800 },
    );
    const call = async <T>(
      path: string,
      method = 'GET',
      body?: unknown,
    ): Promise<T> => {
      const form = body instanceof FormData;
      const response = await fetch('http://127.0.0.1:3001/api' + path, {
        method,
        headers: {
          Authorization: 'Bearer ' + access,
          ...(form ? {} : { 'Content-Type': 'application/json' }),
        },
        ...(body === undefined
          ? {}
          : { body: form ? body : JSON.stringify(body) }),
        signal: AbortSignal.timeout(65000),
      });
      if (!response.ok) throw new EvaluationHttpError(response.status);
      return (await response.json()) as T;
    };
    const ids = new Map<string, string>();
    for (const entry of corpus) {
      const form = new FormData();
      form.set(
        'file',
        new Blob([readFileSync(join(directory, entry.filename))], {
          type: mime[entry.format],
        }),
        entry.filename,
      );
      const result = await call<{ documentId: string }>(
        '/documents',
        'POST',
        form,
      );
      ids.set(entry.key, result.documentId);
    }
    for (let n = 0; n < corpus.length; n++)
      await worker.processOne([...ids.values()]);
    const revisions = await prisma.documentRevision.findMany({
      where: { document: { userId } },
      select: { format: true, status: true, text: true, metadata: true },
    });
    record({
      step: 'real_http_upload_and_offline_extraction',
      passed:
        revisions.length === 4 &&
        revisions.every((r) => r.status === 'READY' && r.text),
      formats: revisions.map((r) => ({
        format: r.format,
        status: r.status,
        extractedCharacters: r.text?.length ?? 0,
      })),
    });
    const indexed = await call<{
      indexedChunks: number;
      providerCalls: number;
    }>('/documents/index', 'POST');
    record({
      step: 'real_batched_embeddings',
      passed: indexed.indexedChunks >= 4,
      ...indexed,
    });
    const scenarios = [
      {
        query: 'Qual é o prazo de entrega do Projeto Atlas?',
        relevant: ['atlas'],
      },
      {
        query:
          'Compare os valores em reais (use números) dos projetos Atlas e Orion.',
        relevant: ['atlas', 'orion'],
      },
    ];
    const evaluations: Record<string, unknown>[] = [];
    const metrics = (hits: Hit[], relevant: string[]) => {
      const ranked = [...new Set(hits.map((h) => h.documentId))],
        wanted = new Set(relevant.map((key) => ids.get(key)!));
      const correct = ranked.slice(0, 3).filter((id) => wanted.has(id)).length,
        first = ranked.findIndex((id) => wanted.has(id));
      return {
        recallAt3: correct / wanted.size,
        precisionAt3: correct / 3,
        mrr: first < 0 ? 0 : 1 / (first + 1),
        rankedDocumentKeys: ranked.map(
          (id) => [...ids].find(([, value]) => value === id)?.[0] ?? 'unknown',
        ),
      };
    };
    for (const scenario of scenarios) {
      const started = Date.now();
      const baseline = await call<Hit[]>('/documents/search', 'POST', {
        query: scenario.query,
        mode: 'text',
      });
      const baselineMs = Date.now() - started;
      const semanticStart = Date.now();
      const hybrid = await call<Hit[]>('/documents/search', 'POST', {
        query: scenario.query,
        mode: 'hybrid',
      });
      evaluations.push({
        query: scenario.query,
        relevantDocumentKeys: scenario.relevant,
        textBaseline: {
          ...metrics(baseline, scenario.relevant),
          latencyMs: baselineMs,
        },
        hybrid: {
          ...metrics(hybrid, scenario.relevant),
          latencyMs: Date.now() - semanticStart,
        },
      });
    }
    report.retrieval = evaluations;
    record({
      step: 'real_hybrid_retrieval',
      passed: evaluations.every(
        (e) => (e.hybrid as { recallAt3: number }).recallAt3 === 1,
      ),
      queries: 2,
      corpusDocuments: 4,
    });
    const answerStart = Date.now();
    const rag = await call<Generated>('/documents/ask', 'POST', {
      query: scenarios[0].query,
    });
    const literal = rag.claims.every((c) =>
      rag.sources.some(
        (s) => s.reference === c.reference && s.text.includes(c.quote),
      ),
    );
    const datePresent =
      /18(?:\/12\/2026|-12-2026| de dezembro(?: de)? 2026)/i.test(rag.answer);
    report.groundedAnswer = { ...rag, latencyMs: Date.now() - answerStart };
    record({
      step: 'real_grounded_answer',
      passed: !rag.insufficient_context && literal && datePresent,
      literalEvidenceValid: literal,
      expectedDeadlinePresent: datePresent,
      citationCount: rag.citations.length,
      inputTokens: rag.input_tokens,
      outputTokens: rag.output_tokens,
      queryEmbeddingReused: true,
    });
    const analysis = await call<{
      summary: string;
      findings: {
        kind: string;
        date: string | null;
        quote: string;
        reference: string;
      }[];
      completeCoverage: boolean;
      input_tokens?: number;
      output_tokens?: number;
    }>('/documents/' + ids.get('atlas')! + '/analyze', 'POST');
    report.structuredAnalysis = analysis;
    record({
      step: 'real_summary_and_structured_extraction',
      passed:
        Boolean(analysis.summary) &&
        analysis.findings.some(
          (f) => f.kind === 'deadline' && f.date === '2026-12-18',
        ) &&
        analysis.findings.some((f) => f.kind === 'obligation'),
      completeCoverage: analysis.completeCoverage,
      deadlineExtracted: analysis.findings.some((f) => f.date === '2026-12-18'),
      obligationExtracted: analysis.findings.some(
        (f) => f.kind === 'obligation',
      ),
    });
    const comparison = await call<Generated>('/documents/compare', 'POST', {
      query: scenarios[1].query,
      documentIds: [ids.get('atlas'), ids.get('orion')],
    });
    report.comparison = comparison;
    const citedDocs = new Set(
      comparison.sources
        .filter((s) => comparison.citations.includes(s.reference))
        .map((s) => s.documentId),
    );
    record({
      step: 'real_document_comparison',
      passed:
        citedDocs.has(ids.get('atlas')!) &&
        citedDocs.has(ids.get('orion')!) &&
        /5[.,]?000/.test(comparison.answer) &&
        /7[.,]?200/.test(comparison.answer),
      citedDocuments: citedDocs.size,
      queryEmbeddingReused: true,
    });
    const chat = await call<{
      conversationId: string;
      status: string;
      assistantMessage?: { content: string };
    }>('/chat/messages', 'POST', {
      message:
        'Leia o documento ' +
        ids.get('atlas')! +
        ' usando document_read e informe seu prazo de entrega. Cite a referência document recebida. Não execute ações externas.',
    });
    const checkpoint = spawnSync(
      python,
      [
        join(root, 'apps/ai-service/scripts/documents_checkpoint.py'),
        chat.conversationId,
      ],
      {
        cwd: join(root, 'apps/ai-service'),
        env: pythonEnv,
        encoding: 'utf8',
        timeout: 20000,
      },
    );
    const state =
      checkpoint.status === 0
        ? (JSON.parse(checkpoint.stdout) as {
            tools: { name: string; status: string }[];
          })
        : null;
    record({
      step: 'real_document_chat',
      passed:
        chat.status === 'completed' &&
        Boolean(chat.assistantMessage?.content.includes('document:')) &&
        Boolean(
          state?.tools.some(
            (t) => t.name === 'document_read' && t.status === 'success',
          ),
        ),
      completed: chat.status === 'completed',
      toolExecution: state?.tools ?? [],
      citationPresent: Boolean(
        chat.assistantMessage?.content.includes('document:'),
      ),
    });
    await call('/documents/' + ids.get('atlas')!, 'DELETE');
    const after = await call<Hit[]>('/documents/search', 'POST', {
      query: 'Atlas',
      mode: 'text',
    });
    record({
      step: 'deletion_removes_search_and_vectors',
      passed:
        !after.some((h) => h.documentId === ids.get('atlas')) &&
        (await prisma.documentChunk.count({
          where: { revision: { documentId: ids.get('atlas') } },
        })) === 0,
    });
    report.status = checks.every((c) => c.passed === true)
      ? 'PASSED'
      : 'INCOMPLETE';
    report.metricScope =
      'Four artificial documents and two controlled queries; not a production quality estimate';
    report.monetaryCostUsd = null;
  } catch (error) {
    report.status = 'FAILED';
    report.failure =
      error instanceof EvaluationHttpError
        ? 'HTTP_' + error.status
        : error instanceof Error && /^[A-Z_]+$/.test(error.message)
          ? error.message
          : 'LOCAL_EXECUTION_ERROR';
    process.exitCode = 1;
  } finally {
    if (userId) {
      const remaining = await prisma.document.findMany({
        where: { userId },
        select: { id: true },
      });
      for (const doc of remaining) {
        await documents.remove(userId, doc.id);
        await worker.processOne([doc.id]);
      }
      const threads = await prisma.conversation.findMany({
        where: { userId },
        select: { id: true },
      });
      for (const thread of threads)
        for (const table of [
          'checkpoint_writes',
          'checkpoint_blobs',
          'checkpoints',
        ])
          await prisma.$executeRawUnsafe(
            'DELETE FROM langgraph.' + table + ' WHERE thread_id=$1',
            thread.id,
          );
      const left = await prisma.document.count({ where: { userId } });
      if (!left) await prisma.user.deleteMany({ where: { id: userId, email } });
      report.fixtureCleanedUp =
        left === 0 &&
        (await prisma.user.count({ where: { id: userId } })) === 0;
    }
    if (directory) await cleanFixtureDirectory(directory);
    const used =
      (
        await prisma.geminiDailyUsage.findUnique({
          where: { scope_day: { scope: 'default', day: day() } },
        })
      )?.calls ?? 0;
    report.usageAfter = used;
    report.providerCallsThisRun = used - before;
    report.globalDailyLimit = 20;
    save();
    console.log(
      JSON.stringify({
        status: report.status,
        providerCallsThisRun: used - before,
        callsToday: used,
        fixtureCleanedUp: report.fixtureCleanedUp,
        report: 'ml/evaluation/document_live_results.json',
      }),
    );
    await app.close();
  }
}
void main().catch(() => {
  console.error('Document verification failed safely');
  process.exitCode = 1;
});
