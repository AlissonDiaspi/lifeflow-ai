import { Injectable } from '@nestjs/common';
import { GmailSyncEngine } from './gmail-sync-engine.service';

@Injectable()
export class GmailSyncService {
  constructor(private readonly engine: GmailSyncEngine) {}

  sync(userId: string, accountId: string, limit = 20) {
    return this.engine.enqueue(userId, accountId, limit);
  }

  refreshRecent(userId: string, accountId: string) {
    return this.engine.refreshRecent(userId, accountId);
  }

  getStatus(userId: string, accountId: string) {
    return this.engine.getStatus(userId, accountId);
  }
}
