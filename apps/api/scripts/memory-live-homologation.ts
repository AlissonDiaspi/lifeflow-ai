import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { JwtService } from '@nestjs/jwt';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { writeFileSync, mkdirSync } from 'node:fs';
import { resolve, dirname } from 'node:path';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
process.env.GMAIL_SYNC_WORKER_ENABLED = 'false';
process.env.GMAIL_PROCESSING_WORKER_ENABLED = 'false';
process.env.GMAIL_DIGEST_WORKER_ENABLED = 'false';

async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: false,
  });
  const prisma = app.get(PrismaService);
  let userId: string | undefined;
  const runId = randomUUID();
  const report: { [key: string]: unknown } = {
    timestamp: new Date().toISOString(),
    fixture: 'memory-controlled-v1',
    provider: 'real Gemini and PostgreSQL/pgvector',
    privateUserData: false,
    checks: [],
  };
  const checks = report.checks as Record<string, unknown>[];
  try {
    const user = await prisma.user.create({
      data: {
        email: 'memory-check-' + runId + '@example.test',
        name: 'Memory verification fixture',
        passwordHash: '!disabled-fixture-' + randomUUID(),
      },
    });
    userId = user.id;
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
      const response = await fetch('http://127.0.0.1:3001/api' + path, {
        method,
        headers: {
          Authorization: 'Bearer ' + access,
          'Content-Type': 'application/json',
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(65000),
      });
      if (!response.ok) throw new Error('HTTP_' + response.status);
      return (await response.json()) as T;
    };
    const data = [
      {
        key: 'study',
        kind: 'PREFERENCE',
        content:
          'Prefiro estudar programação pela manhã, antes das nove horas.',
      },
      {
        key: 'style',
        kind: 'PREFERENCE',
        content: 'Prefiro respostas objetivas em português brasileiro.',
      },
      {
        key: 'goal',
        kind: 'FACT',
        content:
          'Meu objetivo profissional é trabalhar como engenheiro de inteligência artificial.',
      },
      {
        key: 'event',
        kind: 'EPISODE',
        content: 'Concluí um curso de PostgreSQL e bancos de dados.',
      },
    ];
    const ids: string[] = [];
    for (const entry of data) {
      const result = await call<{ memory: { id: string } }>(
        '/memories',
        'POST',
        entry,
      );
      ids.push(result.memory.id);
    }
    const duplicate = await call<{ deduplicated: boolean }>(
      '/memories',
      'POST',
      data[0],
    );
    checks.push({
      step: 'http_crud_and_deduplication',
      passed: duplicate.deduplicated,
      memoryCount: ids.length,
    });
    const indexed = await call<{ indexed: number; providerCalls: number }>(
      '/memories/index',
      'POST',
    );
    checks.push({
      step: 'real_embeddings',
      passed: indexed.indexed === data.length,
      ...indexed,
    });
    const cases = [
      {
        query: 'Em qual período do dia gosto de aprender programação?',
        expected: ids[0],
      },
      { query: 'Qual carreira profissional quero seguir?', expected: ids[2] },
      {
        query: 'Como devem ser escritas as respostas para mim?',
        expected: ids[1],
      },
    ];
    let top1 = 0,
      recall3 = 0,
      mrr = 0;
    for (let i = 0; i < cases.length; i++) {
      const c = cases[i];
      const hits = await call<{ id: string; score: number }[]>(
        '/memories/search',
        'POST',
        { query: c.query, mode: 'hybrid' },
      );
      const rank = hits.findIndex((h) => h.id === c.expected) + 1;
      if (rank === 1) top1++;
      if (rank > 0 && rank <= 3) recall3++;
      if (rank > 0) mrr += 1 / rank;
      checks.push({
        step: 'real_hybrid_retrieval',
        case: i + 1,
        expectedRank: rank || null,
        resultCount: hits.length,
      });
    }
    report.retrieval = {
      queries: cases.length,
      corpusSize: data.length,
      top1: top1 / cases.length,
      recallAt3: recall3 / cases.length,
      mrr: mrr / cases.length,
      scope: 'small controlled fixture; not production quality estimate',
    };
    const chat = await call<{
      conversationId: string;
      status: string;
      assistantMessage?: { content: string };
    }>('/chat/messages', 'POST', {
      message:
        'Qual horário prefiro para estudar programação? Use a memória disponível e cite a referência memory correspondente. Não use ferramentas externas.',
    });
    checks.push({
      step: 'real_chat_context',
      passed:
        chat.status === 'completed' &&
        Boolean(chat.assistantMessage?.content.includes('memory:' + ids[0])) &&
        /manh[ãa]|nove|9/.test(chat.assistantMessage?.content ?? ''),
      completed: chat.status === 'completed',
      memoryCitationPresent: Boolean(
        chat.assistantMessage?.content.includes('memory:' + ids[0]),
      ),
    });
    await call('/memories/' + ids[0], 'DELETE');
    const after = await call<{ id: string }[]>('/memories/search', 'POST', {
      query: 'estudar programação',
      mode: 'text',
    });
    const deleted =
      (await prisma.personalMemory.count({ where: { id: ids[0] } })) === 0;
    checks.push({
      step: 'deletion_removes_memory_and_vector',
      passed: deleted && !after.some((h) => h.id === ids[0]),
    });
    report.status = checks.every((c) => c.passed !== false)
      ? 'PASSED'
      : 'INCOMPLETE';
    report.maximumPlannedProviderCalls = 6;
  } catch (error) {
    report.status = 'FAILED';
    report.failure =
      error instanceof Error && /^HTTP_\d+$/.test(error.message)
        ? error.message
        : typeof (error as { code?: unknown })?.code === 'string'
          ? (error as { code: string }).code
          : 'LOCAL_EXECUTION_ERROR';
    process.exitCode = 1;
  } finally {
    const threads = userId
      ? await prisma.conversation.findMany({
          where: { userId },
          select: { id: true },
        })
      : [];
    for (const thread of threads) {
      // Only this script's temporary graph thread, never a user's historical conversations.
      for (const table of [
        'checkpoint_writes',
        'checkpoint_blobs',
        'checkpoints',
      ])
        await prisma.$executeRawUnsafe(
          'DELETE FROM langgraph.' + table + ' WHERE thread_id=$1',
          thread.id,
        );
    }
    if (userId)
      await prisma.user.deleteMany({
        where: { id: userId, email: 'memory-check-' + runId + '@example.test' },
      });
    report.fixtureCleanedUp = Boolean(userId);
    const path = resolve(
      __dirname,
      '../../../../ml/evaluation/memory_live_results.json',
    );
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, JSON.stringify(report, null, 2), 'utf8');
    console.log(JSON.stringify(report));
    await app.close();
  }
}
void main().catch(() => {
  console.error('Memory live verification failed safely');
  process.exitCode = 1;
});
