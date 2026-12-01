import {
  Injectable,
  OnModuleInit,
  OnApplicationShutdown,
} from '@nestjs/common';

import { PrismaClient } from '../../generated/prisma/client';
import { PrismaPg } from '@prisma/adapter-pg';
import { Pool } from 'pg';

@Injectable()
export class PrismaService
  extends PrismaClient
  implements OnModuleInit, OnApplicationShutdown
{
  readonly databasePool: Pool;
  constructor() {
    const connectionString = process.env.DATABASE_URL;

    if (!connectionString) {
      throw new Error('DATABASE_URL is not configured');
    }

    const databasePool = new Pool({
      connectionString,
      max: 10,
      connectionTimeoutMillis: 3000,
      idleTimeoutMillis: 10000,
      statement_timeout: 15000,
      idle_in_transaction_session_timeout: 20000,
    });
    databasePool.on('error', () =>
      process.stderr.write('{"event":"database.pool_error"}\n'),
    );
    const adapter = new PrismaPg(databasePool, { disposeExternalPool: true });

    super({ adapter });
    this.databasePool = databasePool;
  }

  async onModuleInit() {
    await this.$connect();
  }

  // Keep connections alive until workers finish their onModuleDestroy hooks.
  async onApplicationShutdown() {
    await this.$disconnect();
  }
}
