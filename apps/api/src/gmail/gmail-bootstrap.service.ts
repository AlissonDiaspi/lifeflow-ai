import { Injectable } from '@nestjs/common';
import { GmailSyncEngine } from './gmail-sync-engine.service';

@Injectable()
export class GmailBootstrapService {
  constructor(private readonly engine: GmailSyncEngine) {}

  run(userId: string, accountId: string, batchSize = 50) {
    return this.engine.enqueue(userId, accountId, batchSize);
  }
}
