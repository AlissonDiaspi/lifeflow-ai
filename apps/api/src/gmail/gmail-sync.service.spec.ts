import { ConflictException } from '@nestjs/common';
import { GmailSyncService } from './gmail-sync.service';
import { GmailBootstrapService } from './gmail-bootstrap.service';
import { GmailSyncEngine } from './gmail-sync-engine.service';

describe('Gmail synchronization HTTP facades', () => {
  const engine = { enqueue: jest.fn(), getStatus: jest.fn() };
  const sync = new GmailSyncService(engine as unknown as GmailSyncEngine);
  const bootstrap = new GmailBootstrapService(
    engine as unknown as GmailSyncEngine,
  );
  beforeEach(() => jest.resetAllMocks());

  it('enqueues synchronization without waiting for Gmail', async () => {
    engine.enqueue.mockResolvedValue({ accepted: true, status: 'QUEUED' });
    expect(await sync.sync('u', 'a', 10)).toEqual({
      accepted: true,
      status: 'QUEUED',
    });
    expect(engine.enqueue).toHaveBeenCalledWith('u', 'a', 10);
  });
  it('keeps the sync default batch size', async () => {
    await sync.sync('u', 'a');
    expect(engine.enqueue).toHaveBeenCalledWith('u', 'a', 20);
  });
  it('enqueues bootstrap using the same coordinator', async () => {
    await bootstrap.run('u', 'a', 5);
    expect(engine.enqueue).toHaveBeenCalledWith('u', 'a', 5);
  });
  it('keeps the bootstrap default batch size', async () => {
    await bootstrap.run('u', 'a');
    expect(engine.enqueue).toHaveBeenCalledWith('u', 'a', 50);
  });
  it.each([0, -1, 101, 1.5])(
    'propagates rejected batch size %s',
    async (size) => {
      engine.enqueue.mockRejectedValue(new ConflictException());
      await expect(sync.sync('u', 'a', size)).rejects.toBeInstanceOf(
        ConflictException,
      );
    },
  );
  it('propagates account authorization failures', async () => {
    engine.enqueue.mockRejectedValue(new ConflictException());
    await expect(bootstrap.run('other-user', 'a')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });
  it('returns safe progress', async () => {
    engine.getStatus.mockResolvedValue({
      bootstrapStatus: 'IN_PROGRESS',
      totalMessagesSynced: 5,
    });
    expect(await sync.getStatus('u', 'a')).toEqual({
      bootstrapStatus: 'IN_PROGRESS',
      totalMessagesSynced: 5,
    });
    expect(engine.getStatus).toHaveBeenCalledWith('u', 'a');
  });
  it('propagates unauthorized status requests', async () => {
    engine.getStatus.mockRejectedValue(new ConflictException());
    await expect(sync.getStatus('other', 'a')).rejects.toBeInstanceOf(
      ConflictException,
    );
  });
});
