import 'dotenv/config';
import { NestFactory } from '@nestjs/core';
import { ConfigService } from '@nestjs/config';
import { JwtService } from '@nestjs/jwt';
import { randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { DocumentsService } from '../src/documents/documents.service';
import { DocumentsWorker } from '../src/documents/documents-worker';
process.env.DOCUMENT_WORKER_ENABLED = 'false';
process.env.GMAIL_SYNC_WORKER_ENABLED = 'false';
process.env.GMAIL_PROCESSING_WORKER_ENABLED = 'false';
process.env.GMAIL_DIGEST_WORKER_ENABLED = 'false';
async function main() {
  const app = await NestFactory.createApplicationContext(AppModule, {
    logger: false,
  });
  const prisma = app.get(PrismaService),
    service = app.get(DocumentsService),
    worker = app.get(DocumentsWorker);
  const email = 'document-worker-' + randomUUID() + '@example.test';
  let userId: string | undefined;
  const report: Record<string, unknown> = {
    timestamp: new Date().toISOString(),
    providerCallsExpected: 0,
  };
  const total = async () =>
    (await prisma.geminiDailyUsage.aggregate({ _sum: { calls: true } }))._sum
      .calls ?? 0;
  const before = await total();
  try {
    userId = (
      await prisma.user.create({
        data: {
          email,
          name: 'Worker verification fixture',
          passwordHash: '!disabled-fixture-' + randomUUID(),
        },
      })
    ).id;
    const session = await prisma.session.create({
      data: {
        userId,
        refreshTokenHash: randomUUID(),
        expiresAt: new Date(Date.now() + 300000),
      },
    });
    const jwt = new JwtService({
      secret: app.get(ConfigService).getOrThrow<string>('JWT_ACCESS_SECRET'),
    });
    const access = await jwt.signAsync(
      { sub: userId, sid: session.id, type: 'access' },
      { expiresIn: 300 },
    );
    const form = new FormData();
    form.set(
      'file',
      new Blob(
        [
          'Verificação local do worker: documento de teste com prazo em dezembro.',
        ],
        { type: 'text/plain' },
      ),
      'worker.txt',
    );
    const response = await fetch('http://127.0.0.1:3001/api/documents', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + access },
      body: form,
      signal: AbortSignal.timeout(10000),
    });
    if (response.status !== 202)
      throw new Error('UPLOAD_HTTP_' + response.status);
    const uploaded = (await response.json()) as { documentId: string };
    const due = Date.now() + 25000;
    let ready = false;
    while (Date.now() < due) {
      const rev = await prisma.documentRevision.findFirst({
        where: { documentId: uploaded.documentId },
      });
      if (rev?.status === 'READY') {
        ready = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    if (!ready) throw new Error('BACKGROUND_EXTRACTION_NOT_COMPLETED');
    const removed = await fetch(
      'http://127.0.0.1:3001/api/documents/' + uploaded.documentId,
      {
        method: 'DELETE',
        headers: { Authorization: 'Bearer ' + access },
        signal: AbortSignal.timeout(10000),
      },
    );
    if (removed.status !== 202)
      throw new Error('DELETE_HTTP_' + removed.status);
    let purged = false;
    while (Date.now() < due) {
      if (
        !(await prisma.document.count({ where: { id: uploaded.documentId } }))
      ) {
        purged = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 500));
    }
    report.backgroundExtractionCompleted = ready;
    report.backgroundPurgeCompleted = purged;
    report.status = purged ? 'PASSED' : 'INCOMPLETE';
  } catch (error) {
    report.status = 'FAILED';
    report.failure =
      error instanceof Error && /^[A-Z_0-9]+$/.test(error.message)
        ? error.message
        : 'LOCAL_ERROR';
    process.exitCode = 1;
  } finally {
    if (userId) {
      for (const doc of await prisma.document.findMany({
        where: { userId },
        select: { id: true },
      })) {
        await service.remove(userId, doc.id);
        await worker.processOne([doc.id]);
      }
      if (!(await prisma.document.count({ where: { userId } })))
        await prisma.user.deleteMany({ where: { id: userId, email } });
      report.fixtureCleanedUp =
        (await prisma.user.count({ where: { id: userId } })) === 0;
    }
    const calls = (await total()) - before;
    report.providerCallsUsed = calls;
    if (calls !== 0) report.status = 'INCOMPLETE';
    writeFileSync(
      resolve(
        __dirname,
        '../../../../ml/evaluation/document_worker_results.json',
      ),
      JSON.stringify(report, null, 2),
      'utf8',
    );
    console.log(JSON.stringify(report));
    await app.close();
  }
}
void main().catch(() => {
  console.error('Worker verification failed safely');
  process.exitCode = 1;
});
