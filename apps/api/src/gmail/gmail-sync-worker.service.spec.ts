import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../prisma/prisma.service';
import { GmailSyncEngine } from './gmail-sync-engine.service';
import { GmailSyncWorker } from './gmail-sync-worker.service';

describe('GmailSyncWorker lifecycle', () => {
  const findMany = jest.fn();
  const runBatch = jest.fn<Promise<unknown>, [string, string, number]>();
  let worker: GmailSyncWorker;
  beforeEach(() => {
    jest.resetAllMocks();
    worker = new GmailSyncWorker(
      { gmailSyncState: { findMany } } as unknown as PrismaService,
      { runBatch } as unknown as GmailSyncEngine,
      new ConfigService({ GMAIL_SYNC_WORKER_ENABLED: 'false' }),
    );
  });
  afterEach(async () => {
    await worker.onModuleDestroy();
    jest.useRealTimers();
  });

  it('can disable automatic polling', () => {
    jest.useFakeTimers();
    worker.onApplicationBootstrap();
    expect(jest.getTimerCount()).toBe(0);
  });

  it('limits concurrency to two accounts and waits for batches on shutdown', async () => {
    let finish!: () => void;
    const pending = new Promise<void>((resolve) => {
      finish = resolve;
    });
    runBatch.mockReturnValue(pending);
    findMany.mockResolvedValue([
      { gmailAccountId: 'a', gmailAccount: { userId: 'u' }, batchSize: 2 },
      { gmailAccountId: 'b', gmailAccount: { userId: 'v' }, batchSize: 3 },
    ]);
    await worker.tick();
    await worker.tick();
    expect(findMany).toHaveBeenCalledTimes(1);
    expect(runBatch).toHaveBeenCalledTimes(2);
    let stopped = false;
    const shutdown = worker.onModuleDestroy().then(() => {
      stopped = true;
    });
    await Promise.resolve();
    expect(stopped).toBe(false);
    finish();
    await shutdown;
    expect(stopped).toBe(true);
  });

  it('does not launch jobs if shutdown starts while a poll is pending', async () => {
    let completePoll!: (jobs: unknown[]) => void;
    findMany.mockReturnValue(
      new Promise((resolve) => {
        completePoll = resolve;
      }),
    );
    const poll = worker.tick();
    const shutdown = worker.onModuleDestroy();
    completePoll([
      { gmailAccountId: 'a', gmailAccount: { userId: 'u' }, batchSize: 2 },
    ]);
    await Promise.all([poll, shutdown]);
    expect(runBatch).not.toHaveBeenCalled();
  });

  it('serializes overlapping polls', async () => {
    let finish!: () => void;
    findMany.mockReturnValue(
      new Promise<void>((resolve) => {
        finish = resolve;
      }).then(() => []),
    );
    const first = worker.tick();
    const second = worker.tick();
    finish();
    await Promise.all([first, second]);
    expect(findMany).toHaveBeenCalledTimes(1);
  });
});
