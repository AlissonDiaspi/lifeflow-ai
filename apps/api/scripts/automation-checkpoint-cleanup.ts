import 'dotenv/config';
import { PrismaService } from '../src/prisma/prisma.service';
import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
// Repair only the known, already-deleted artificial chat from the phase 8 evaluation.
async function main() {
  const prisma = new PrismaService(),
    path = resolve(
      __dirname,
      '../../../..',
      'ml/evaluation/automation_chat_live_results.json',
    );
  try {
    const evidence = JSON.parse(readFileSync(path, 'utf8')) as {
      testPrefix: string;
      fixtureConversationIds?: string[];
      checkpointCleanupVerifiedAt?: string;
      fixtureCheckpointRowsRemaining?: number;
    };
    if (!/^LifeFlow teste fase 8 [a-f0-9]{8}$/.test(evidence.testPrefix))
      throw new Error('INVALID_FIXTURE_PREFIX');
    const rows = await prisma.$queryRaw<
      { thread_id: string }[]
    >`SELECT DISTINCT thread_id FROM langgraph.checkpoint_blobs WHERE position(convert_to(${evidence.testPrefix}, 'UTF8') in blob)>0`;
    const ids = [
      ...new Set([
        ...(evidence.fixtureConversationIds ?? []),
        ...rows.map((r) => r.thread_id),
      ]),
    ];
    for (const id of ids) {
      if (
        !/^[a-f0-9-]{36}$/.test(id) ||
        (await prisma.conversation.count({ where: { id } }))
      )
        throw new Error('FIXTURE_OWNERSHIP_NOT_CONFIRMED');
      for (const table of [
        'checkpoint_writes',
        'checkpoint_blobs',
        'checkpoints',
      ])
        await prisma.$executeRawUnsafe(
          'DELETE FROM langgraph.' + table + ' WHERE thread_id=$1',
          id,
        );
    }
    const remaining = await prisma.$queryRaw<
      { count: bigint }[]
    >`SELECT count(*) FROM langgraph.checkpoint_blobs WHERE position(convert_to(${evidence.testPrefix}, 'UTF8') in blob)>0`;
    evidence.fixtureConversationIds = ids;
    evidence.checkpointCleanupVerifiedAt = new Date().toISOString();
    evidence.fixtureCheckpointRowsRemaining = Number(remaining[0].count);
    writeFileSync(path, JSON.stringify(evidence, null, 2), 'utf8');
    console.log(
      JSON.stringify({
        status:
          evidence.fixtureCheckpointRowsRemaining === 0 ? 'PASSED' : 'FAILED',
        verifiedFixtureThreads: ids.length,
        fixtureCheckpointRowsRemaining: evidence.fixtureCheckpointRowsRemaining,
        geminiCalls: 0,
      }),
    );
  } finally {
    await prisma.$disconnect();
  }
}
void main().catch(() => {
  console.error('Known fixture checkpoint cleanup failed safely');
  process.exitCode = 1;
});
