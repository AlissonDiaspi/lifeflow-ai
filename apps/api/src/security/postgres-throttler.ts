import { Injectable, ServiceUnavailableException } from '@nestjs/common';
import type { ThrottlerStorage } from '@nestjs/throttler';
import { createHash } from 'node:crypto';
import { PrismaService } from '../prisma/prisma.service';
@Injectable()
export class PostgresThrottler implements ThrottlerStorage {
  constructor(private readonly prisma: PrismaService) {}
  async increment(
    key: string,
    ttl: number,
    limit: number,
    blockDuration: number,
    name: string,
  ) {
    const hash = createHash('sha256')
      .update(name + '\0' + key)
      .digest('hex');
    try {
      const rows = await this.prisma.$queryRaw<
        {
          hits: number;
          expiresAt: Date;
          blockedUntil: Date | null;
          now: Date;
        }[]
      >`
        INSERT INTO "HttpRateLimit" ("key",hits,"expiresAt") VALUES (${hash},1,CURRENT_TIMESTAMP+${ttl}*INTERVAL '1 millisecond')
        ON CONFLICT ("key") DO UPDATE SET
        hits=CASE WHEN "HttpRateLimit"."expiresAt"<=CURRENT_TIMESTAMP AND COALESCE("HttpRateLimit"."blockedUntil",CURRENT_TIMESTAMP)<=CURRENT_TIMESTAMP THEN 1 ELSE LEAST("HttpRateLimit".hits+1,1000000) END,
        "expiresAt"=CASE WHEN "HttpRateLimit"."expiresAt"<=CURRENT_TIMESTAMP AND COALESCE("HttpRateLimit"."blockedUntil",CURRENT_TIMESTAMP)<=CURRENT_TIMESTAMP THEN CURRENT_TIMESTAMP+${ttl}*INTERVAL '1 millisecond' ELSE "HttpRateLimit"."expiresAt" END,
        "blockedUntil"=CASE WHEN "HttpRateLimit"."expiresAt"<=CURRENT_TIMESTAMP AND COALESCE("HttpRateLimit"."blockedUntil",CURRENT_TIMESTAMP)<=CURRENT_TIMESTAMP THEN NULL WHEN "HttpRateLimit".hits>=${limit} THEN COALESCE("HttpRateLimit"."blockedUntil",CURRENT_TIMESTAMP+${blockDuration}*INTERVAL '1 millisecond') ELSE NULL END
        RETURNING hits,"expiresAt","blockedUntil",CURRENT_TIMESTAMP AS now`;
      const row = rows[0];
      return {
        totalHits: row.hits,
        timeToExpire: Math.max(
          0,
          Math.ceil((row.expiresAt.getTime() - row.now.getTime()) / 1000),
        ),
        isBlocked:
          row.hits > limit ||
          (!!row.blockedUntil && row.blockedUntil > row.now),
        timeToBlockExpire: row.blockedUntil
          ? Math.max(
              0,
              Math.ceil(
                (row.blockedUntil.getTime() - row.now.getTime()) / 1000,
              ),
            )
          : 0,
      };
    } catch {
      throw new ServiceUnavailableException('Request throttling unavailable');
    }
  }
}
