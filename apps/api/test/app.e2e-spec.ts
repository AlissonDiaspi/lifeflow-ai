import { Test } from '@nestjs/testing';
import { INestApplication } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import request from 'supertest';
import type { Server } from 'node:http';
import { AppModule } from '../src/app.module';
import { PrismaService } from '../src/prisma/prisma.service';
import { PostgresThrottler } from '../src/security/postgres-throttler';
import { ThrottlerStorageService } from '@nestjs/throttler';

describe('Application health and Gmail module wiring (e2e)', () => {
  let app: INestApplication<Server>;
  beforeAll(async () => {
    const module = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PostgresThrottler)
      .useValue(new ThrottlerStorageService())
      .overrideProvider(PrismaService)
      .useValue({ $queryRaw: jest.fn().mockResolvedValue([{ value: 1 }]) })
      .overrideProvider(ConfigService)
      .useValue(
        new ConfigService({
          JWT_ACCESS_SECRET: 'synthetic-access-secret',
          GMAIL_TOKEN_ENCRYPTION_KEY: '1'.repeat(64),
          GMAIL_SYNC_WORKER_ENABLED: 'false',
          GMAIL_PROCESSING_WORKER_ENABLED: 'false',
          GMAIL_DIGEST_WORKER_ENABLED: 'false',
        }),
      )
      .compile();
    app = module.createNestApplication<INestApplication<Server>>();
    app.setGlobalPrefix('api');
    await app.init();
  });
  afterAll(async () => {
    await app?.close();
  });
  it('serves the actual /api/health contract', async () => {
    const response = await request(app.getHttpServer())
      .get('/api/health')
      .expect(200);
    expect(response.body).toMatchObject({
      status: 'ok',
      service: 'lifeflow-api',
      database: 'connected',
    });
  });
  it('protects Gmail dashboard through the full application module', async () => {
    await request(app.getHttpServer())
      .get('/api/integrations/gmail/accounts/not-authorized/dashboard')
      .expect(401);
  });
});
